// Unit tests for StatusBanner: the message, its commands, and Retry.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { StatusBanner } from './StatusBanner'

describe('StatusBanner', () => {
  it('renders nothing without a problem', () => {
    const { container } = render(<StatusBanner banner={null} checking={false} onRetry={vi.fn()} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('shows the message as an alert, with commands as code', () => {
    render(
      <StatusBanner
        banner={{ kind: 'model-missing', text: 'Run `ollama pull gemma3:12b`, then press Retry.' }}
        checking={false}
        onRetry={vi.fn()}
      />,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('Run ollama pull gemma3:12b, then press Retry.')
    expect(screen.getByText('ollama pull gemma3:12b').tagName).toBe('CODE')
  })

  it('Retry calls back, and is disabled while checking', async () => {
    const onRetry = vi.fn()
    const banner = { kind: 'other', text: 'x' }
    const { rerender } = render(<StatusBanner banner={banner} checking={false} onRetry={onRetry} />)

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledOnce()

    rerender(<StatusBanner banner={banner} checking onRetry={onRetry} />)
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled()
  })

  it('shows another way to fix it beside Retry', () => {
    render(
      <StatusBanner
        banner={{ kind: 'ollama-unreachable', text: 'Down.' }}
        checking={false}
        onRetry={vi.fn()}
        action={<button type="button">Start Ollama</button>}
      />,
    )

    const buttons = screen.getAllByRole('button').map((item) => item.textContent)
    expect(buttons).toEqual(['Start Ollama', 'Retry'])
  })
})
