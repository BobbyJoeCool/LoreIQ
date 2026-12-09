// Unit tests for MessageList: the conversation, its hint, and following new text.
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MessageList } from './MessageList'
import type { Turn } from './useChat'

function turn(id: number, role: Turn['role'], content: string, state: Turn['state'] = 'done'): Turn {
  return { id, role, content, state }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('MessageList', () => {
  it('scrolls to the newest text, unless told not to follow', () => {
    // jsdom has no layout, so no scrollIntoView of its own.
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    const turns = [turn(1, 'user', 'an innkeeper'), turn(2, 'assistant', 'Here are three')]

    const { unmount } = render(<MessageList campaignId={1} turns={turns} streaming={false} />)
    expect(scroll).toHaveBeenCalled()
    unmount()

    scroll.mockClear()
    render(<MessageList campaignId={1} turns={turns} streaming={false} follow={false} />)
    expect(scroll).not.toHaveBeenCalled()
    delete (Element.prototype as Partial<Element>).scrollIntoView
  })

  it('shows a hint before the first message', () => {
    render(<MessageList campaignId={1} turns={[]} streaming={false} />)

    expect(screen.getByText(/Ask your Co-DM for an NPC/)).toBeInTheDocument()
  })

  it('shows the conversation in order, labelled by speaker', () => {
    render(
      <MessageList
        campaignId={1}
        turns={[turn(1, 'user', 'an innkeeper'), turn(2, 'assistant', 'Here are three')]}
        streaming={false}
      />,
    )

    const articles = screen.getAllByRole('article')
    expect(articles.map((a) => a.getAttribute('aria-label'))).toEqual(['You', 'Co-DM'])
    expect(articles[0]).toHaveTextContent('an innkeeper')
    expect(articles[1]).toHaveTextContent('Here are three')
  })

  it('renders the Co-DM reply as Markdown', () => {
    render(
      <MessageList
        campaignId={1}
        turns={[turn(1, 'assistant', '1. **The Debt Collector.** Wants coin.\n2. Second')]}
        streaming={false}
      />,
    )

    expect(screen.getByText('The Debt Collector.').tagName).toBe('STRONG')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })

  it('does not render raw HTML from the model', () => {
    render(
      <MessageList campaignId={1} turns={[turn(1, 'assistant', 'Hi <img src=x onerror="alert(1)">')]} streaming={false} />,
    )

    expect(document.querySelector('img')).toBeNull()
  })

  it('shows user text as typed, without Markdown', () => {
    render(<MessageList campaignId={1} turns={[turn(1, 'user', '**not bold**')]} streaming={false} />)

    expect(screen.getByText('**not bold**')).toBeInTheDocument()
  })

  it('shows Thinking… while waiting for the first words', () => {
    render(<MessageList campaignId={1} turns={[turn(1, 'user', 'hi'), turn(2, 'assistant', '', 'streaming')]} streaming />)

    expect(screen.getByText('Thinking…')).toBeInTheDocument()
    expect(screen.getByRole('log')).toHaveAttribute('aria-busy', 'true')
  })

  it('notes stopped and failed replies', () => {
    render(
      <MessageList
        campaignId={1}
        turns={[turn(1, 'assistant', 'Half', 'stopped'), turn(2, 'assistant', 'Part', 'failed')]}
        streaming={false}
      />,
    )

    expect(screen.getByText('Stopped')).toBeInTheDocument()
    expect(screen.getByText('Stopped early')).toBeInTheDocument()
  })
})
