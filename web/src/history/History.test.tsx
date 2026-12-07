import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, fakeApi, savedChat } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

const rows = () => within(screen.getByRole('list', { name: 'Saved chats' })).getAllByRole('listitem')

function withChats() {
  const api = fakeApi([campaign(1, 'Zaonus')])
  api.conversations.set(1, [
    savedChat(10, 'Older rumor', '2026-11-02T12:00:00.000Z'),
    savedChat(11, 'Newest chat', '2026-12-05T12:00:00.000Z'),
    savedChat(12, 'Middle chat', '2026-11-20T12:00:00.000Z'),
  ])
  return api
}

describe('the History list', () => {
  it('lists every saved chat, newest activity first, with its date', async () => {
    withChats()
    renderRoute('/campaigns/1/history')

    expect(await screen.findByRole('heading', { name: 'History' })).toBeInTheDocument()
    expect(rows().map((row) => within(row).getByRole('link').textContent)).toEqual([
      'Newest chat',
      'Middle chat',
      'Older rumor',
    ])
    expect(within(rows()[2]).getByText('Nov 2').tagName).toBe('TIME')
  })

  it('tags the newest chat Current and opens it on the Chat screen', async () => {
    withChats()
    const { path } = renderRoute('/campaigns/1/history')

    const first = (await screen.findAllByRole('listitem'))[0]
    expect(within(first).getByText('Current')).toBeInTheDocument()
    expect(within(rows()[1]).queryByText('Current')).not.toBeInTheDocument()
    await userEvent.click(within(first).getByRole('link', { name: 'Newest chat' }))

    expect(path()).toBe('/campaigns/1/chat')
  })

  it('opens an older chat read-only', async () => {
    withChats()
    const { path } = renderRoute('/campaigns/1/history')

    await userEvent.click(await screen.findByRole('link', { name: 'Older rumor' }))

    expect(path()).toBe('/campaigns/1/history/10')
    expect(await screen.findByRole('heading', { name: 'Older rumor' })).toBeInTheDocument()
  })

  it('after New chat, no saved chat is Current', async () => {
    withChats()
    renderRoute('/campaigns/1/chat')
    await screen.findByText('A reply about Newest chat.')
    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))
    await userEvent.click(screen.getByRole('link', { name: 'History' }))

    await screen.findByRole('list', { name: 'Saved chats' })
    expect(screen.queryByText('Current')).not.toBeInTheDocument()
    expect(within(rows()[0]).getByRole('link')).toHaveAttribute('href', '/campaigns/1/history/11')
  })

  it('says when there are no saved chats', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/history')

    expect(await screen.findByText(/No saved chats yet/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Start a chat' })).toHaveAttribute('href', '/campaigns/1/chat')
  })

  it('shows a banner with Retry when the list fails to load', async () => {
    const api = withChats()
    api.fail = (method, path) => method === 'GET' && path === '/api/campaigns/1/conversations'
    renderRoute('/campaigns/1/history')

    const retry = await screen.findByRole('button', { name: /retry/i })
    api.fail = null
    await userEvent.click(retry)

    expect(await screen.findByRole('link', { name: 'Older rumor' })).toBeInTheDocument()
  })

  it('is a tab in the campaign header, after Chat', async () => {
    withChats()
    renderRoute('/campaigns/1/history')

    const tabs = within(await screen.findByRole('navigation', { name: 'Campaign sections' }))
    expect(tabs.getAllByRole('link').map((link) => link.textContent)).toEqual(['Chat', 'History', 'Live', 'Lore'])
    expect(tabs.getByRole('link', { name: 'History' })).toHaveAttribute('aria-current', 'page')
  })
})

describe('a saved chat', () => {
  it('shows its messages, the reply states and sources, with no text box', async () => {
    const api = withChats()
    api.conversations.get(1)!.push(
      savedChat(13, 'Stopped one', '2026-10-01T12:00:00.000Z', {
        messages: [
          { id: 1, role: 'user', content: 'An NPC', state: null, sources: null, created_at: '2026-10-01T12:00:00.000Z' },
          {
            id: 2,
            role: 'assistant',
            content: '**Mara**, a fence',
            state: 'stopped',
            sources: {
              type: 'sources',
              entries: [{ id: 7, name: 'Mara', type: 'npc', dm_only: false, score: 0.9, reasons: [] }],
              search_note: null,
            },
            created_at: '2026-10-01T12:00:00.000Z',
          },
        ],
      }),
    )
    renderRoute('/campaigns/1/history/13')

    expect(await screen.findByRole('heading', { name: 'Stopped one' })).toBeInTheDocument()
    expect(screen.getByText('Oct 1')).toBeInTheDocument()
    expect(screen.getByText('An NPC')).toBeInTheDocument()
    expect(screen.getByText('Mara', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByText('Stopped')).toBeInTheDocument()
    const used = screen.getByText(/^Used:/)
    expect(within(used).getByRole('link', { name: 'Mara' })).toHaveAttribute('href', '/campaigns/1/lore/7')
    expect(screen.getByText(/Older chats are read-only/)).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '← All chats' })).toHaveAttribute('href', '/campaigns/1/history')
  })

  it('points the current chat to the Chat screen', async () => {
    withChats()
    renderRoute('/campaigns/1/history/11')

    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Continue it on the Chat screen' })).toHaveAttribute(
        'href',
        '/campaigns/1/chat',
      ),
    )
    expect(screen.queryByText(/Older chats are read-only/)).not.toBeInTheDocument()
  })

  it('says when the chat is gone', async () => {
    withChats()
    renderRoute('/campaigns/1/history/99')

    expect(await screen.findByRole('heading', { name: 'Chat not found' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'See all chats' })).toHaveAttribute('href', '/campaigns/1/history')
  })

  it('treats a malformed id as not found', async () => {
    withChats()
    renderRoute('/campaigns/1/history/abc')

    expect(await screen.findByRole('heading', { name: 'Chat not found' })).toBeInTheDocument()
  })

  it('shows a banner with Retry when the chat fails to load', async () => {
    const api = withChats()
    api.fail = (_method, path) => path === '/api/campaigns/1/conversations/10'
    renderRoute('/campaigns/1/history/10')

    const retry = await screen.findByRole('button', { name: /retry/i })
    api.fail = null
    await userEvent.click(retry)

    expect(await screen.findByRole('heading', { name: 'Older rumor' })).toBeInTheDocument()
  })
})
