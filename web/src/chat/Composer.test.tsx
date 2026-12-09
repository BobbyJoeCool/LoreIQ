// Unit tests for Composer: Enter, Shift+Enter, Send and Stop.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { Composer } from './Composer'

function Harness({
  streaming = false,
  initial = '',
  onSend = vi.fn(),
  onStop = vi.fn(),
}: {
  streaming?: boolean
  initial?: string
  onSend?: () => void
  onStop?: () => void
}) {
  const [draft, setDraft] = useState(initial)
  return (
    <Composer draft={draft} streaming={streaming} onChange={setDraft} onSend={onSend} onStop={onStop} />
  )
}

const box = () => screen.getByRole('textbox', { name: 'Message the Co-DM' })

describe('Composer', () => {
  it('Enter sends', async () => {
    const onSend = vi.fn()
    render(<Harness onSend={onSend} />)

    await userEvent.type(box(), 'a tavern{Enter}')

    expect(onSend).toHaveBeenCalledOnce()
  })

  it('Shift+Enter adds a new line instead of sending', async () => {
    const onSend = vi.fn()
    render(<Harness onSend={onSend} />)

    await userEvent.type(box(), 'line one{Shift>}{Enter}{/Shift}line two')

    expect(onSend).not.toHaveBeenCalled()
    expect(box()).toHaveValue('line one\nline two')
  })

  it('the Send button sends', async () => {
    const onSend = vi.fn()
    render(<Harness onSend={onSend} initial="a rumor" />)

    await userEvent.click(screen.getByRole('button', { name: 'Send' }))

    expect(onSend).toHaveBeenCalledOnce()
  })

  it('Send is disabled for an empty or whitespace-only message, and Enter does nothing', async () => {
    const onSend = vi.fn()
    render(<Harness onSend={onSend} />)

    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    await userEvent.type(box(), '   {Enter}')

    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(onSend).not.toHaveBeenCalled()
  })

  it('while a reply streams, the box is disabled and Stop replaces Send', async () => {
    const onStop = vi.fn()
    render(<Harness streaming onStop={onStop} initial="next" />)

    expect(box()).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))

    expect(onStop).toHaveBeenCalledOnce()
  })

  it('shows a character counter only near the 4,000-character limit', () => {
    const { unmount } = render(<Harness initial={'x'.repeat(3499)} />)
    expect(screen.queryByText(/\/ 4,000/)).not.toBeInTheDocument()
    unmount()

    render(<Harness initial={'x'.repeat(3600)} />)
    expect(screen.getByText('3,600 / 4,000')).toBeInTheDocument()
  })

  it('caps the message at 4,000 characters', () => {
    render(<Harness />)

    expect(box()).toHaveAttribute('maxLength', '4000')
  })
})
