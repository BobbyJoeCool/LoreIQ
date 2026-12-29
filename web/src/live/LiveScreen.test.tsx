// Unit tests for the Live screen: quick buttons, taps, the feed and its failures.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, fakeApi, liveCard } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

const cards = () => within(screen.getByRole('region', { name: 'Live feed' })).queryAllByRole('article')
const context = () => screen.getByRole('textbox', { name: /Context/ })
const button = (name: string) => screen.findByRole('button', { name })

describe('the Live screen', () => {
  it('shows the pack’s quick buttons and an empty feed', async () => {
    fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/live')

    expect(await button('🧑 NPC')).toBeEnabled()
    expect(screen.getByRole('button', { name: '🍺 Tavern' })).toBeInTheDocument()
    expect(await screen.findByText(/Tap a button for three quick ideas/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear feed' })).not.toBeInTheDocument()
  })

  it('is reached from the campaign tabs', async () => {
    fakeApi([campaign(1, 'Alpha')])
    const app = renderRoute('/campaigns/1/chat')
    await userEvent.click(await screen.findByRole('link', { name: 'Live' }))
    expect(app.path()).toBe('/campaigns/1/live')
  })

  it('taps a button with the context, clears the context, and shows the card with its options', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/live')

    await button('🧑 NPC')
    await userEvent.type(context(), 'in Brinemoor')
    await userEvent.click(await button('🧑 NPC'))

    await waitFor(() => expect(cards()).toHaveLength(1))
    const card = cards()[0]
    expect(within(card).getByRole('heading', { name: '🧑 NPC' })).toBeInTheDocument()
    expect(within(card).getByText('“in Brinemoor”')).toBeInTheDocument()
    expect(within(card).getAllByRole('listitem')).toHaveLength(3)
    expect(within(card).getByText('A npc in Brinemoor')).toBeInTheDocument()
    expect(context()).toHaveValue('')
    const tap = api.calls.find((call) => call.path === '/api/campaigns/1/quick/npc')
    expect(tap?.body).toEqual({ input: 'in Brinemoor', mode: 'live' })
  })

  it('shows the saved feed oldest first, newest at the bottom, with stopped cards marked (D105)', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.cards.set(1, [
      liveCard(1, { button: 'tavern' }),
      liveCard(2, { button: 'npc', state: 'stopped', reply: '1. Mara' }),
    ])
    renderRoute('/campaigns/1/live')

    await waitFor(() => expect(cards()).toHaveLength(2))
    expect(within(cards()[0]).getByRole('heading')).toHaveTextContent('Tavern')
    expect(within(cards()[0]).queryByText('Stopped')).not.toBeInTheDocument()
    expect(within(cards()[1]).getByRole('heading')).toHaveTextContent('NPC')
    expect(within(cards()[1]).getByText('Stopped')).toBeInTheDocument()
  })

  it('shows a card whose button the pack no longer has by its id, without Again', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.cards.set(1, [liveCard(1, { button: 'dragon' })])
    renderRoute('/campaigns/1/live')

    await waitFor(() => expect(cards()).toHaveLength(1))
    expect(within(cards()[0]).getByRole('heading', { name: 'dragon' })).toBeInTheDocument()
    expect(within(cards()[0]).queryByRole('button', { name: 'Again' })).not.toBeInTheDocument()
  })

  it('runs Again with the same button and context, as a new card at the bottom (D96)', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.cards.set(1, [liveCard(1, { button: 'name', input: 'a ship' })])
    renderRoute('/campaigns/1/live')

    await waitFor(() => expect(cards()).toHaveLength(1))
    await userEvent.click(within(cards()[0]).getByRole('button', { name: 'Again' }))

    await waitFor(() => expect(cards()).toHaveLength(2))
    expect(within(cards()[1]).getByText('A name a ship')).toBeInTheDocument()
    const tap = api.calls.find((call) => call.path === '/api/campaigns/1/quick/name')
    expect(tap?.body).toEqual({ input: 'a ship', mode: 'live' })
  })

  it('expands an option into a new chat conversation and sends the follow-up (D95)', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    const answer = { provider: 'hailiq' as const, via: 'groq', model: 'groq/small', fallback: null }
    const sources = { type: 'sources' as const, entries: [], search_note: null, answer }
    api.cards.set(1, [liveCard(1, { button: 'npc', input: 'a dwarf', sources })])
    const app = renderRoute('/campaigns/1/live')

    await waitFor(() => expect(cards()).toHaveLength(1))
    expect(within(cards()[0]).getByText('HailIQ · groq')).toBeInTheDocument()
    await userEvent.click(
      within(cards()[0]).getByRole('button', { name: 'Expand option 2 in the chat' }),
    )

    await waitFor(() => expect(app.path()).toBe('/campaigns/1/chat'))
    expect(await screen.findByText('Alpha heard: Tell me more about option 2.')).toBeInTheDocument()
    const chat = api.calls.find((call) => call.path === '/api/campaigns/1/chat')
    // A new conversation, opening with the card (D95; saved with it, Phase 5).
    expect(chat?.body).toEqual({
      conversation_id: null,
      message: 'Tell me more about option 2.',
      earlier: [
        { role: 'user', content: 'NPC: a dwarf' },
        {
          role: 'assistant',
          content: '1. Mara\n2. Tobin\n3. Wex',
          sources, // who wrote the card included
        },
      ],
      mode: 'prep',
    })
  })

  it('sends the follow-up once even when StrictMode replays the chat’s effects', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.cards.set(1, [liveCard(1)])
    const app = renderRoute('/campaigns/1/live', { strict: true })

    await waitFor(() => expect(cards()).toHaveLength(1))
    await userEvent.click(
      within(cards()[0]).getByRole('button', { name: 'Expand option 3 in the chat' }),
    )

    await waitFor(() => expect(app.path()).toBe('/campaigns/1/chat'))
    expect(await screen.findByText('Alpha heard: Tell me more about option 3.')).toBeInTheDocument()
    expect(screen.getAllByText('Tell me more about option 3.')).toHaveLength(1)
    expect(api.calls.filter((call) => call.path === '/api/campaigns/1/chat')).toHaveLength(1)
  })

  it('asks before replacing a chat that has turns, and cancelling keeps it', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.cards.set(1, [liveCard(1)])
    const app = renderRoute('/campaigns/1/chat')
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message the Co-DM' }), 'hi{Enter}')
    await screen.findByText('Alpha heard: hi')

    await userEvent.click(screen.getByRole('link', { name: 'Live' }))
    await waitFor(() => expect(cards()).toHaveLength(1))
    await userEvent.click(within(cards()[0]).getByRole('button', { name: 'Expand option 1 in the chat' }))
    const dialog = await screen.findByRole('dialog', { name: 'Start a new conversation?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(app.path()).toBe('/campaigns/1/live')

    await userEvent.click(within(cards()[0]).getByRole('button', { name: 'Expand option 1 in the chat' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Start new conversation' }))
    await waitFor(() => expect(app.path()).toBe('/campaigns/1/chat'))
    expect(await screen.findByText('Alpha heard: Tell me more about option 1.')).toBeInTheDocument()
    expect(screen.queryByText('Alpha heard: hi')).not.toBeInTheDocument()
  })

  it('clears the feed after confirming', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.cards.set(1, [liveCard(1), liveCard(2)])
    renderRoute('/campaigns/1/live')

    await waitFor(() => expect(cards()).toHaveLength(2))
    await userEvent.click(screen.getByRole('button', { name: 'Clear feed' }))
    const dialog = await screen.findByRole('dialog', { name: 'Clear the Live feed' })
    expect(dialog).toHaveTextContent('They stay in History')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Clear feed' }))

    await waitFor(() => expect(cards()).toHaveLength(0))
    expect(api.calls.some((c) => c.method === 'DELETE' && c.path === '/api/campaigns/1/live-cards')).toBe(true)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('loads older cards above the rest with Show older', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.cards.set(
      1,
      Array.from({ length: 52 }, (_, index) => liveCard(index + 1, { input: `card ${index + 1}` })),
    )
    renderRoute('/campaigns/1/live')

    await waitFor(() => expect(cards()).toHaveLength(50))
    expect(cards()[0]).toHaveTextContent('“card 3”')
    expect(cards()[49]).toHaveTextContent('“card 52”')
    await userEvent.click(screen.getByRole('button', { name: 'Show older' }))
    await waitFor(() => expect(cards()).toHaveLength(52))
    expect(cards()[0]).toHaveTextContent('“card 1”')
    expect(cards()[51]).toHaveTextContent('“card 52”')
    expect(screen.queryByRole('button', { name: 'Show older' })).not.toBeInTheDocument()
  })

  it('puts the context line and buttons after the feed, an odd last button on a row of its own', async () => {
    fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/live')

    const name = await button('🏷️ Name')
    const feed = screen.getByRole('region', { name: 'Live feed' })
    const controls = screen.getByRole('form', { name: 'Quick buttons' })
    expect(feed.compareDocumentPosition(controls) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(name).toHaveAttribute('data-wide')
    expect(await button('🧑 NPC')).not.toHaveAttribute('data-wide')
  })

  it('says when the screen can’t be kept on', async () => {
    vi.stubGlobal('isSecureContext', false)
    fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/live')

    const note = await screen.findByText(
      'The screen may go dark: browsers only keep it on over HTTPS.',
    )
    // Beside the buttons, not in the feed, where it would scroll out of sight.
    expect(screen.getByRole('form', { name: 'Quick buttons' })).toContainElement(note)
    expect(screen.getByRole('region', { name: 'Live feed' })).not.toContainElement(note)
  })

  it('disables the buttons and offers Stop while a reply streams', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    let release = () => {}
    api.hold = null
    renderRoute('/campaigns/1/live')
    await button('🧑 NPC')
    api.hold = new Promise<void>((resolve) => (release = resolve))

    await userEvent.click(screen.getByRole('button', { name: '🧑 NPC' }))
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '🍺 Tavern' })).toBeDisabled()

    api.hold = null
    release()
    await waitFor(() => expect(screen.getByRole('button', { name: '🍺 Tavern' })).toBeEnabled())
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
  })

  it('says what went wrong when a tap fails, and saves nothing', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.fail = (method, path) => method === 'POST' && path.includes('/quick/')
    renderRoute('/campaigns/1/live')

    await userEvent.click(await button('🧑 NPC'))
    expect(await screen.findByRole('alert')).toHaveTextContent('The LoreIQ server returned HTTP 500')
    expect(cards()).toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('loads the Live model as it opens, so the first tap doesn’t wait for it', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/live')

    await button('🧑 NPC')
    expect(api.calls).toContainEqual({ method: 'POST', path: '/api/model-settings/live/warm', body: undefined })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('says on opening when the Live model isn’t installed, with a way to Settings', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    const message =
      'The Live model "phi4-mini" isn\'t installed. Pick another in Settings, or run `ollama pull phi4-mini`.'
    api.warmError = { status: 503, code: 'model_not_found', message }
    const app = renderRoute('/campaigns/1/live')

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    await userEvent.click(screen.getByRole('link', { name: 'Open Settings' }))
    expect(app.path()).toBe('/settings')
  })

  it('leaves other warm-up failures to the first tap', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.warmError = { status: 503, code: 'ollama_unavailable', message: "Can't reach Ollama." }
    renderRoute('/campaigns/1/live')

    await button('🧑 NPC')
    await waitFor(() =>
      expect(api.calls.some((call) => call.path.endsWith('/warm'))).toBe(true),
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('links a tap’s missing-model error to Settings', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    const message = 'The Live model "phi4-mini" isn\'t installed. Pick another in Settings, or run `ollama pull phi4-mini`.'
    api.quickError = { status: 503, code: 'model_not_found', message }
    renderRoute('/campaigns/1/live')

    await userEvent.click(await button('🧑 NPC'))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(message)
    expect(within(alert).getByRole('link', { name: 'Open Settings' })).toHaveAttribute('href', '/settings')
  })

  it('a tap that finds Ollama down offers to start it', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.ollama = { ...api.ollama, state: 'stopped' }
    api.quickError = { status: 503, code: 'ollama_unavailable', message: "Can't reach Ollama." }
    renderRoute('/campaigns/1/live')

    await userEvent.click(await button('🧑 NPC'))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("Can't reach Ollama.")
    await userEvent.click(await within(alert).findByRole('button', { name: 'Start Ollama' }))

    await waitFor(() => expect(screen.queryByText("Can't reach Ollama.")).not.toBeInTheDocument())
    expect(api.ollama.managed).toBe(true)
  })

  it('other tap failures don\'t offer Start', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.ollama = { ...api.ollama, state: 'stopped' }
    api.quickError = { status: 503, code: 'model_not_found', message: 'The Live model is missing.' }
    renderRoute('/campaigns/1/live')

    await userEvent.click(await button('🧑 NPC'))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The Live model is missing.')
    expect(within(alert).queryByRole('button', { name: 'Start Ollama' })).not.toBeInTheDocument()
  })
})
