// Unit tests for the History screens: the list, saved chats and Live days.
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

  it('tags the newest chat Current; its page leads on to the Chat screen', async () => {
    withChats()
    const { path } = renderRoute('/campaigns/1/history')

    const first = (await screen.findAllByRole('listitem'))[0]
    expect(within(first).getByText('Current')).toBeInTheDocument()
    expect(within(rows()[1]).queryByText('Current')).not.toBeInTheDocument()
    await userEvent.click(within(first).getByRole('link', { name: 'Newest chat' }))

    expect(path()).toBe('/campaigns/1/history/11')
    await userEvent.click(await screen.findByRole('link', { name: 'Continue it on the Chat screen' }))
    expect(path()).toBe('/campaigns/1/chat')
  })

  it('marks a chat held in the Obsidian plugin, in the list and on its page', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.conversations.set(1, [
      savedChat(10, 'From the desk', '2026-12-01T12:00:00.000Z', { client: 'obsidian' }),
      savedChat(11, 'From the web', '2026-11-01T12:00:00.000Z', { client: 'web' }),
      savedChat(12, 'From before v1.1', '2026-10-01T12:00:00.000Z'),
    ])
    renderRoute('/campaigns/1/history')

    await screen.findByRole('heading', { name: 'History' })
    expect(within(rows()[0]).getByText('Obsidian')).toHaveAttribute('title', 'Started in the Obsidian plugin')
    expect(within(rows()[1]).queryByText('Obsidian')).not.toBeInTheDocument()
    expect(within(rows()[2]).queryByText('Obsidian')).not.toBeInTheDocument()

    await userEvent.click(within(rows()[0]).getByRole('link', { name: 'From the desk' }))
    expect(await screen.findByRole('heading', { name: 'From the desk' })).toBeInTheDocument()
    expect(screen.getByText('Obsidian')).toBeInTheDocument()
  })

  it('shows no Obsidian mark on a web chat\'s page', async () => {
    withChats()
    renderRoute('/campaigns/1/history/10')

    expect(await screen.findByRole('heading', { name: 'Older rumor' })).toBeInTheDocument()
    expect(screen.queryByText('Obsidian')).not.toBeInTheDocument()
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
  it('shows a chat started from a quick button by the button\'s label', async () => {
    const api = withChats()
    const at = '2026-10-01T12:00:00.000Z'
    api.conversations.get(1)!.push(
      savedChat(13, 'A tavern', at, {
        messages: [
          { id: 1, role: 'user', content: 'Three taverns or inns the DM could put…', label: '🍺 Tavern — by the docks', state: null, sources: null, created_at: at },
          { id: 2, role: 'assistant', content: '1. The Gull', state: 'done', sources: { type: 'sources', entries: [], search_note: null }, created_at: at },
        ],
      }),
    )
    renderRoute('/campaigns/1/history/13')

    expect(await screen.findByRole('article', { name: 'You' })).toHaveTextContent('🍺 Tavern — by the docks')
    expect(screen.queryByText(/Three taverns or inns/)).not.toBeInTheDocument()
  })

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

describe('renaming and deleting', () => {
  function withHistory() {
    const api = withChats()
    api.liveDays.set(1, [
      liveDay(70, null, '2026-11-25T19:00:00.000Z', [liveCard(1, { created_at: '2026-11-25T19:00:00.000Z' })]),
    ])
    return api
  }

  it('renames a chat, trimmed to one line', async () => {
    const api = withHistory()
    renderRoute('/campaigns/1/history/10')
    await userEvent.click(await screen.findByRole('button', { name: 'Rename' }))

    const dialog = await screen.findByRole('dialog', { name: 'Rename chat' })
    const box = within(dialog).getByRole('textbox', { name: 'Title' })
    expect(box).toHaveValue('Older rumor')
    expect(box).toHaveAttribute('maxLength', '80')
    await userEvent.clear(box)
    await userEvent.type(box, '  The   smuggler ')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('heading', { level: 2, name: 'The smuggler' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.calls.at(-3)).toMatchObject({ method: 'PATCH', path: '/api/campaigns/1/conversations/10', body: { title: 'The smuggler' } })
    await userEvent.click(screen.getByRole('link', { name: '← All chats' }))
    expect(await screen.findByRole('link', { name: 'The smuggler' })).toBeInTheDocument()
  })

  it('refuses an empty title with an error under the field', async () => {
    const api = withHistory()
    renderRoute('/campaigns/1/history/10')
    await userEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    const dialog = await screen.findByRole('dialog', { name: 'Rename chat' })
    await userEvent.clear(within(dialog).getByRole('textbox', { name: 'Title' }))
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Title' }), '   ')

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(within(dialog).getByText('Enter a title.')).toBeInTheDocument()
    expect(within(dialog).getByRole('textbox', { name: 'Title' })).toHaveAttribute('aria-invalid', 'true')
    expect(api.calls.some((call) => call.method === 'PATCH')).toBe(false)
  })

  it("shows the server's error when a rename fails", async () => {
    const api = withHistory()
    renderRoute('/campaigns/1/history/10')
    await userEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    api.fail = (method) => method === 'PATCH'
    const dialog = await screen.findByRole('dialog', { name: 'Rename chat' })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Couldn't rename the chat: Boom.")
  })

  it('deletes an older chat after confirming, back to the list', async () => {
    withHistory()
    const { path } = renderRoute('/campaigns/1/history/10')
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    const dialog = await screen.findByRole('dialog', { name: 'Delete chat' })
    expect(dialog).toHaveTextContent('Delete “Older rumor”? Its messages are deleted too. This can\'t be undone.')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete chat' }))

    await waitFor(() => expect(path()).toBe('/campaigns/1/history'))
    await screen.findByRole('list', { name: 'Saved chats' })
    expect(screen.queryByRole('link', { name: 'Older rumor' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Newest chat' })).toBeInTheDocument()
  })

  it('Cancel keeps the chat', async () => {
    const api = withHistory()
    renderRoute('/campaigns/1/history/10')
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete chat' })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false)
  })

  it('deleting the current chat starts a new one on the Chat screen', async () => {
    const api = withHistory()
    renderRoute('/campaigns/1/chat')
    await screen.findByText('A reply about Newest chat.')
    await userEvent.click(screen.getByRole('link', { name: 'History' }))
    await userEvent.click(await screen.findByRole('link', { name: 'Newest chat' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    const dialog = await screen.findByRole('dialog', { name: 'Delete chat' })
    expect(dialog).toHaveTextContent("It's your current chat, so the Chat screen starts a new one.")
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete chat' }))
    await screen.findByRole('list', { name: 'Saved chats' })
    expect(screen.queryByText('Current')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('link', { name: 'Chat' }))
    const box = await screen.findByRole('textbox')
    expect(screen.queryByText('A reply about Newest chat.')).not.toBeInTheDocument()
    await userEvent.type(box, 'A new start{Enter}')
    await waitFor(() => expect(api.calls.some((call) => call.path === '/api/campaigns/1/chat')).toBe(true))
    const sent = api.calls.find((call) => call.path === '/api/campaigns/1/chat')
    expect(sent?.body).not.toHaveProperty('conversation_id', 11)
  })

  it('deleting the current chat before the Chat screen loads still starts a new one', async () => {
    const api = withHistory()
    renderRoute('/campaigns/1/history/11')
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    const dialog = await screen.findByRole('dialog', { name: 'Delete chat' })
    expect(dialog).toHaveTextContent("It's your current chat, so the Chat screen starts a new one.")
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete chat' }))
    await screen.findByRole('list', { name: 'Saved chats' })
    expect(screen.queryByText('Current')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('link', { name: 'Chat' }))
    const box = await screen.findByRole('textbox')
    expect(screen.queryByText('A reply about Older rumor.')).not.toBeInTheDocument()
    await userEvent.type(box, 'A new start{Enter}')
    await waitFor(() => expect(api.calls.some((call) => call.path === '/api/campaigns/1/chat')).toBe(true))
    const sent = api.calls.find((call) => call.path === '/api/campaigns/1/chat')
    expect(sent?.body).not.toHaveProperty('conversation_id', 10)
  })

  it('renames a Live day', async () => {
    withHistory()
    renderRoute('/campaigns/1/history/live/70')
    await userEvent.click(await screen.findByRole('button', { name: 'Rename' }))

    const dialog = await screen.findByRole('dialog', { name: 'Rename Live day' })
    expect(within(dialog).getByRole('textbox', { name: 'Title' })).toHaveValue('Live — Nov 25')
    await userEvent.clear(within(dialog).getByRole('textbox', { name: 'Title' }))
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Title' }), 'Ambush at the docks')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('heading', { level: 2, name: 'Ambush at the docks' })).toBeInTheDocument()
  })

  it('deletes a Live day, and its cards leave the Live screen', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    const { path } = renderRoute('/campaigns/1/live')
    await userEvent.click(await screen.findByRole('button', { name: '🧑 NPC' }))
    await screen.findByRole('article', { name: '🧑 NPC' })
    await userEvent.click(screen.getByRole('link', { name: 'History' }))
    await userEvent.click(await screen.findByRole('link', { name: /^Live — / }))
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    const dialog = await screen.findByRole('dialog', { name: 'Delete Live day' })
    expect(dialog).toHaveTextContent('Its 1 card is deleted too, including any still on the Live screen.')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete Live day' }))
    await waitFor(() => expect(path()).toBe('/campaigns/1/history'))
    expect(await screen.findByText(/Nothing saved yet/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('link', { name: 'Live' }))
    await screen.findByRole('button', { name: '🧑 NPC' })
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
  })

  it('a paired phone sees neither Rename nor Delete', async () => {
    const api = withHistory()
    api.device = 'paired'
    renderRoute('/campaigns/1/history/10')
    await screen.findByRole('heading', { level: 2, name: 'Older rumor' })

    expect(screen.queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('a paired phone sees neither on a Live day', async () => {
    const api = withHistory()
    api.device = 'paired'
    renderRoute('/campaigns/1/history/live/70')
    await screen.findByRole('heading', { level: 2, name: 'Live — Nov 25' })

    expect(screen.queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })
})
