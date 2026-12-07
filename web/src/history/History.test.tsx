import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, fakeApi, liveCard, liveDay, savedChat } from '../test/fakeApi'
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

  it('says when nothing is saved yet', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/history')

    expect(await screen.findByText(/Nothing saved yet/)).toBeInTheDocument()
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

describe('Live days in History', () => {
  function withDays() {
    const api = withChats()
    api.liveDays.set(1, [
      liveDay(70, null, '2026-11-25T19:00:00.000Z', [
        liveCard(1, { button: 'npc', input: 'in town', reply: '1. **Mara**\n2. Tobin\n3. Wex', created_at: '2026-11-25T19:00:00.000Z' }),
        liveCard(2, { button: 'tavern', input: '', reply: '1. A storm', created_at: '2026-11-25T20:00:00.000Z' }),
      ]),
      liveDay(71, 'The drowned bell', '2026-12-06T02:00:00.000Z', [
        liveCard(3, { created_at: '2026-12-06T02:00:00.000Z' }),
      ]),
    ])
    return api
  }

  it('mixes Live days in with the chats, newest first, tagged Live', async () => {
    withDays()
    renderRoute('/campaigns/1/history')

    await screen.findByRole('list', { name: 'Saved chats' })
    expect(rows().map((row) => within(row).getByRole('link').textContent)).toEqual([
      'The drowned bell',
      'Newest chat',
      'Live — Nov 25',
      'Middle chat',
      'Older rumor',
    ])
    expect(within(rows()[0]).getByText('Live')).toBeInTheDocument()
    expect(within(rows()[0]).getByRole('link')).toHaveAttribute('href', '/campaigns/1/history/live/71')
    expect(within(rows()[1]).getByText('Current')).toBeInTheDocument()
  })

  it('lists Live days even with no chats', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.liveDays.set(1, [liveDay(70, null, '2026-11-25T19:00:00.000Z', [liveCard(1)])])
    renderRoute('/campaigns/1/history')

    expect(await screen.findByRole('link', { name: 'Live — Nov 25' })).toBeInTheDocument()
    expect(screen.queryByText(/Nothing saved yet/)).not.toBeInTheDocument()
  })

  it('shows a banner when the Live days fail to load, and Retry recovers', async () => {
    const api = withDays()
    api.fail = (_method, path) => path === '/api/campaigns/1/live-days'
    renderRoute('/campaigns/1/history')

    const retry = await screen.findByRole('button', { name: /retry/i })
    api.fail = null
    await userEvent.click(retry)
    expect(await screen.findByRole('link', { name: 'The drowned bell' })).toBeInTheDocument()
  })

  it('opens a day read-only with every card, oldest first', async () => {
    withDays()
    renderRoute('/campaigns/1/history/live/70')

    expect(await screen.findByRole('heading', { level: 2, name: 'Live — Nov 25' })).toBeInTheDocument()
    expect(screen.getByText(/Live play · 2 cards/)).toBeInTheDocument()
    const cards = screen.getAllByRole('article')
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual(['🧑 NPC', '🍺 Tavern'])
    expect(within(cards[0]).getByText('“in town”')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /again/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('Expand on a past card opens it in the chat', async () => {
    withDays()
    const { path } = renderRoute('/campaigns/1/history/live/70')

    await userEvent.click(await screen.findByRole('button', { name: 'Expand option 2 in the chat' }))

    await waitFor(() => expect(path()).toBe('/campaigns/1/chat'))
    // The chat opens with the card and sends "Tell me more about option 2." at once.
    const you = await screen.findAllByRole('article', { name: 'You' })
    expect(you[0]).toHaveTextContent('NPC: in town')
    await waitFor(() =>
      expect(screen.getAllByRole('article', { name: 'You' }).at(-1)).toHaveTextContent('Tell me more about option 2.'),
    )
  })

  it('says when the day is gone', async () => {
    withDays()
    renderRoute('/campaigns/1/history/live/999')

    expect(await screen.findByRole('heading', { name: 'Day not found' })).toBeInTheDocument()
  })

  it('a card cleared from the Live screen is still in its day', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/live')
    await userEvent.click(await screen.findByRole('button', { name: '🧑 NPC' }))
    await screen.findByRole('article', { name: '🧑 NPC' })
    await userEvent.click(screen.getByRole('button', { name: 'Clear feed' }))
    const dialog = await screen.findByRole('dialog', { name: 'Clear the Live feed' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Clear feed' }))
    await waitFor(() => expect(screen.queryByRole('article')).not.toBeInTheDocument())

    await userEvent.click(screen.getByRole('link', { name: 'History' }))
    await userEvent.click(await screen.findByRole('link', { name: /^Live — / }))
    expect(await screen.findByRole('article', { name: '🧑 NPC' })).toBeInTheDocument()
  })
})
