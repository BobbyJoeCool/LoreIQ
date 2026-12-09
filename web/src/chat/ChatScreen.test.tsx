// Unit tests for the Chat screen in a campaign: replies, sources, banners and saved chats.
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, entry, fakeApi } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'
import { OLLAMA_RECHECK_MS } from './ChatScreen'

afterEach(() => {
  vi.unstubAllGlobals()
})

const box = () => screen.getByRole('textbox', { name: 'Message the Co-DM' })
const replies = () => screen.queryAllByRole('article', { name: 'Co-DM' })

async function send(text: string) {
  await userEvent.type(await screen.findByRole('textbox', { name: 'Message the Co-DM' }), text)
  await userEvent.keyboard('{Enter}')
}

async function switchTo(name: string) {
  await userEvent.click(screen.getByRole('button', { name: /Switch campaign/ }))
  await userEvent.click(screen.getByRole('link', { name }))
  await screen.findByRole('button', { name: `Switch campaign, current: ${name}` })
}

describe('the chat in a campaign', () => {
  it("sends to the campaign in the URL", async () => {
    const api = fakeApi([campaign(1, 'Alpha'), campaign(2, 'Beta')])
    renderRoute('/campaigns/2/chat')

    await send('a rumor')

    expect(await screen.findByText('Beta heard: a rumor')).toBeInTheDocument()
    expect(api.calls.some((call) => call.path === '/api/campaigns/2/chat')).toBe(true)
  })

  it("keeps each campaign's conversation and draft when switching back and forth (D34)", async () => {
    fakeApi([campaign(1, 'Alpha'), campaign(2, 'Beta')])
    renderRoute('/campaigns/1/chat')

    await send('first question')
    await screen.findByText('Alpha heard: first question')
    await userEvent.type(box(), 'a note for later')

    await switchTo('Beta')
    expect(replies()).toHaveLength(0)
    expect(box()).toHaveValue('')
    await send('second question')
    await screen.findByText('Beta heard: second question')

    await switchTo('Alpha')
    expect(replies()).toHaveLength(1)
    expect(replies()[0]).toHaveTextContent('Alpha heard: first question')
    expect(box()).toHaveValue('a note for later')
  })

  it('shows the notes a reply used, or that it used none', async () => {
    fakeApi([campaign(1, 'Alpha')], [entry(5, 1, 'Borin Ironhand')])
    renderRoute('/campaigns/1/chat')

    await send('Who is Borin Ironhand?')
    const reply = await screen.findByRole('article', { name: 'Co-DM' })
    const used = await within(reply).findByText(/^Used:/)
    expect(within(used).getByRole('link', { name: 'Borin Ironhand' })).toHaveAttribute(
      'href',
      '/campaigns/1/lore/5',
    )

    await send('Any rumors?')
    await waitFor(() => expect(replies()).toHaveLength(2))
    expect(replies()[1]).toHaveTextContent('No campaign notes used')
  })

  it('keeps the conversation when visiting the campaign list and coming back', async () => {
    fakeApi([campaign(1, 'Alpha')])
    const app = renderRoute('/campaigns/1/chat')
    await send('hello')
    await screen.findByText('Alpha heard: hello')

    await act(() => app.router.navigate('/campaigns'))
    await act(() => app.router.navigate('/campaigns/1/chat'))

    expect(await screen.findByText('Alpha heard: hello')).toBeInTheDocument()
  })

  it("deleting a campaign drops its conversation, so a new campaign never inherits it", async () => {
    const api = fakeApi([campaign(1, 'Alpha'), campaign(2, 'Beta')])
    const app = renderRoute('/campaigns/2/chat')
    await send('secret plans')
    await screen.findByText('Beta heard: secret plans')

    await act(() => app.router.navigate('/campaigns'))
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Beta' }))
    const dialog = screen.getByRole('dialog')
    await userEvent.type(within(dialog).getByRole('textbox'), 'Beta')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete campaign' }))
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // SQLite can give the next campaign the deleted one's id.
    api.campaigns.unshift(campaign(2, 'Gamma'))
    await act(() => app.router.navigate('/campaigns/2/chat'))

    await screen.findByRole('button', { name: 'Switch campaign, current: Gamma' })
    expect(replies()).toHaveLength(0)
    expect(screen.queryByText(/secret plans/)).not.toBeInTheDocument()
  })

  it('a campaign deleted elsewhere turns into "Campaign not found" after a send', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    await screen.findByRole('textbox', { name: 'Message the Co-DM' })

    api.campaigns = []
    await send('anyone there?')

    expect(await screen.findByRole('heading', { name: 'Campaign not found' })).toBeInTheDocument()
  })

  it('opens on the campaign\'s latest saved chat, which a reload brings back', async () => {
    fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    await send('an old question')
    await screen.findByText('Alpha heard: an old question')
    cleanup()

    // A fresh page: nothing in memory, so the chat comes from the server.
    renderRoute('/campaigns/1/chat')

    expect(await screen.findByText('Alpha heard: an old question')).toBeInTheDocument()
    await send('a follow-up')
    await screen.findByText('Alpha heard: a follow-up')
    expect(replies()).toHaveLength(2)
  })

  it('says it is loading the last chat, and sending waits for it', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    let release!: () => void
    api.hold = new Promise((resolve) => (release = resolve))
    api.holdOnly = (_method, path) => path.endsWith('/conversations/latest')
    renderRoute('/campaigns/1/chat')

    expect(await screen.findByText('Loading your last chat…')).toBeInTheDocument()
    expect(box()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    release()
    api.hold = null
    expect(await screen.findByText(/Ask your Co-DM for an NPC/)).toBeInTheDocument()
    expect(box()).toBeEnabled()
  })

  it('New chat starts a fresh conversation; the old one stays saved', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    const newChat = await screen.findByRole('button', { name: 'New chat' })
    await waitFor(() => expect(screen.queryByText('Loading your last chat…')).not.toBeInTheDocument())
    expect(newChat).toBeDisabled() // nothing to leave yet

    await send('first chat')
    await screen.findByText('Alpha heard: first chat')
    await userEvent.click(newChat)

    expect(replies()).toHaveLength(0)
    expect(newChat).toBeDisabled()
    await send('second chat')
    await screen.findByText('Alpha heard: second chat')
    const chats = api.calls.filter((call) => call.path === '/api/campaigns/1/chat')
    expect((chats[1].body as { conversation_id: number | null }).conversation_id).toBeNull()
    expect(api.conversations.get(1)).toHaveLength(2)
  })

  it('a chat deleted elsewhere says so and keeps the message', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    await send('first')
    await screen.findByText('Alpha heard: first')

    api.conversations.set(1, [])
    await send('second')

    expect(await screen.findByText('This chat was deleted. Press New chat to start another.')).toBeInTheDocument()
    expect(box()).toHaveValue('second')
  })
})

describe('quick buttons at the start of a chat (#75)', () => {
  const quickGroup = () => screen.findByRole('group', { name: 'Quick buttons' })
  const dmTurns = () => screen.queryAllByRole('article', { name: 'You' })
  const chatCalls = (api: ReturnType<typeof fakeApi>) =>
    api.calls.filter((call) => call.path === '/api/campaigns/1/chat')

  it('an empty chat offers the pack\'s buttons; a tap starts it in Prep', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    const group = await quickGroup()
    expect(within(group).getAllByRole('button').map((button) => button.textContent)).toEqual([
      '🧑 NPC',
      '🍺 Tavern',
      '🏷️ Name',
    ])
    expect(screen.getByText(/Anything typed in the box goes with it as context/)).toBeInTheDocument()

    await userEvent.click(within(group).getByRole('button', { name: '🧑 NPC' }))

    expect(await screen.findByText('Alpha heard: Prep request for NPC: nothing')).toBeInTheDocument()
    expect(dmTurns().map((turn) => turn.textContent)).toEqual(['🧑 NPC'])
    expect(chatCalls(api)[0].body).toEqual({ quick: { button: 'npc', input: '' }, mode: 'prep' })
    expect(screen.queryByRole('group', { name: 'Quick buttons' })).not.toBeInTheDocument()
  })

  it('what is typed goes with the tap as its context, and the box clears', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    const group = await quickGroup()
    await userEvent.type(box(), '  a dwarf smith ')

    await userEvent.click(within(group).getByRole('button', { name: '🍺 Tavern' }))

    await screen.findByText('Alpha heard: Prep request for Tavern: a dwarf smith')
    expect(dmTurns().map((turn) => turn.textContent)).toEqual(['🍺 Tavern — a dwarf smith'])
    expect(box()).toHaveValue('')
    expect(chatCalls(api)[0].body).toMatchObject({ quick: { button: 'tavern', input: 'a dwarf smith' } })
  })

  it('the buttons come back with New chat', async () => {
    fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    await send('first chat')
    await screen.findByText('Alpha heard: first chat')
    expect(screen.queryByRole('group', { name: 'Quick buttons' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'New chat' }))

    expect(await quickGroup()).toBeInTheDocument()
  })

  it('a reload shows the tap by its label, not the full request', async () => {
    fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    await userEvent.type(await screen.findByRole('textbox', { name: 'Message the Co-DM' }), 'a smith')
    await userEvent.click(within(await quickGroup()).getByRole('button', { name: '🧑 NPC' }))
    await screen.findByText('Alpha heard: Prep request for NPC: a smith')
    cleanup()

    renderRoute('/campaigns/1/chat')

    expect(await screen.findByText('🧑 NPC — a smith')).toBeInTheDocument()
    expect(screen.queryByText(/^Prep request for NPC/)).not.toBeInTheDocument()
  })

  it('context over 200 characters disables the buttons and says why', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    const group = await quickGroup()
    await userEvent.click(box())
    await userEvent.paste('x'.repeat(201))

    expect(within(group).getByRole('button', { name: '🧑 NPC' })).toBeDisabled()
    expect(screen.getByText(/at most 200 characters/)).toBeInTheDocument()

    await userEvent.keyboard('{Backspace}')
    expect(within(group).getByRole('button', { name: '🧑 NPC' })).toBeEnabled()
    expect(screen.queryByText(/at most 200 characters/)).not.toBeInTheDocument()
    expect(chatCalls(api)).toHaveLength(0)
  })

  it('a tap that fails before any reply puts the context back and keeps the buttons', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    const group = await quickGroup()
    await userEvent.type(box(), 'a smith')
    api.fail = (method, path) => method === 'POST' && path === '/api/campaigns/1/chat'

    await userEvent.click(within(group).getByRole('button', { name: '🧑 NPC' }))

    await waitFor(() => expect(box()).toHaveValue('a smith'))
    expect(dmTurns()).toHaveLength(0)
    expect(await quickGroup()).toBeInTheDocument()
  })

  it('no buttons while the last chat is still loading', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    let release!: () => void
    api.hold = new Promise((resolve) => (release = resolve))
    api.holdOnly = (_method, path) => path.endsWith('/conversations/latest')
    renderRoute('/campaigns/1/chat')

    expect(await screen.findByText('Loading your last chat…')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Quick buttons' })).not.toBeInTheDocument()
    release()
    api.hold = null
    expect(await quickGroup()).toBeInTheDocument()
  })

  it('a campaign with a saved chat opens on it, without the buttons', async () => {
    fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    await send('an old question')
    await screen.findByText('Alpha heard: an old question')
    cleanup()

    renderRoute('/campaigns/1/chat')

    await screen.findByText('Alpha heard: an old question')
    expect(screen.queryByRole('group', { name: 'Quick buttons' })).not.toBeInTheDocument()
  })
})

describe('Prep actions on an empty chat (step 6.1)', () => {
  const actionGroup = () => screen.findByRole('group', { name: 'Prep actions' })
  const dmTurns = () => screen.queryAllByRole('article', { name: 'You' })
  const chatBody = (api: ReturnType<typeof fakeApi>) =>
    api.calls.find((call) => call.path === '/api/campaigns/1/chat')?.body
  const recap = (id: number, name: string) => entry(id, 1, name, { type: 'recap' })

  it('lists the pack\'s actions; those reading recaps wait for one', async () => {
    fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    const group = await actionGroup()

    expect(within(group).getAllByRole('button').map((button) => button.textContent)).toEqual([
      '🎲 Consequences',
      '🧵 Loose threads',
      '✨ Generate',
      '📜 Recap to prep',
    ])
    expect(await screen.findByText('Loose threads and Recap to prep need a session recap in the lore.')).toBeInTheDocument()
    expect(within(group).getByRole('button', { name: '🧵 Loose threads' })).toBeDisabled()
    expect(within(group).getByRole('button', { name: '📜 Recap to prep' })).toBeDisabled()
    expect(within(group).getByRole('button', { name: '🎲 Consequences' })).toBeEnabled()
  })

  it('Consequences asks what the party did, starting from what is typed', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    const group = await actionGroup()
    await userEvent.type(box(), 'They burned')

    await userEvent.click(within(group).getByRole('button', { name: '🎲 Consequences' }))
    const dialog = await screen.findByRole('dialog', { name: '🎲 Consequences' })
    const answer = within(dialog).getByRole('textbox', { name: 'What did the party do?' })
    expect(answer).toHaveValue('They burned')
    await userEvent.clear(answer)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Answer “What did the party do?”.')

    await userEvent.type(answer, '  the warehouse ')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start' }))

    expect(await screen.findByText('Alpha heard: Action Consequences: the warehouse')).toBeInTheDocument()
    expect(dmTurns().map((turn) => turn.textContent)).toEqual(['🎲 Consequences — the warehouse'])
    expect(chatBody(api)).toEqual({ prep: { action: 'consequences', input: 'the warehouse' }, mode: 'prep' })
    expect(box()).toHaveValue('')
    expect(screen.queryByRole('group', { name: 'Prep actions' })).not.toBeInTheDocument()
  })

  it('Loose threads starts at once when the campaign has a recap', async () => {
    const api = fakeApi([campaign(1, 'Alpha')], [recap(5, 'Session 1')])
    renderRoute('/campaigns/1/chat')
    const button = within(await actionGroup()).getByRole('button', { name: '🧵 Loose threads' })
    await waitFor(() => expect(button).toBeEnabled())

    await userEvent.click(button)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await screen.findByText('Alpha heard: Action Loose threads: nothing')
    expect(dmTurns().map((turn) => turn.textContent)).toEqual(['🧵 Loose threads'])
    expect(chatBody(api)).toEqual({ prep: { action: 'loose-threads' }, mode: 'prep' })
  })

  it('Generate needs a choice; its hint is optional', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    await userEvent.click(within(await actionGroup()).getByRole('button', { name: '✨ Generate' }))
    const dialog = await screen.findByRole('dialog', { name: '✨ Generate' })
    expect(within(dialog).getByRole('textbox', { name: 'Hint (optional)' })).toBeInTheDocument()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Start' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose what to generate.')

    await userEvent.click(within(dialog).getByRole('radio', { name: 'Loot' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start' }))

    await screen.findByText('Alpha heard: Action Generate: Loot')
    expect(dmTurns().map((turn) => turn.textContent)).toEqual(['✨ Generate — Loot'])
    expect(chatBody(api)).toEqual({ prep: { action: 'generate', input: '', choice: 'Loot' }, mode: 'prep' })
  })

  it('Recap to prep picks the latest recap, numbers sorted as numbers, or another', async () => {
    const api = fakeApi([campaign(1, 'Alpha')], [recap(5, 'Session 10'), recap(6, 'Session 2')])
    renderRoute('/campaigns/1/chat')
    const button = within(await actionGroup()).getByRole('button', { name: '📜 Recap to prep' })
    await waitFor(() => expect(button).toBeEnabled())
    await userEvent.click(button)
    const dialog = await screen.findByRole('dialog', { name: '📜 Recap to prep' })
    const picker = within(dialog).getByRole('combobox', { name: 'Recap' })
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['Session 2', 'Session 10'])
    expect(picker).toHaveValue('5')

    await userEvent.selectOptions(picker, 'Session 2')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start' }))

    await screen.findByText('Alpha heard: Action Recap to prep: Session 2')
    expect(dmTurns().map((turn) => turn.textContent)).toEqual(['📜 Recap to prep — Session 2'])
    expect(chatBody(api)).toEqual({ prep: { action: 'recap-to-prep', recap_id: 6 }, mode: 'prep' })
  })

  it('Cancel closes the form and sends nothing', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    await userEvent.click(within(await actionGroup()).getByRole('button', { name: '🎲 Consequences' }))
    const dialog = await screen.findByRole('dialog', { name: '🎲 Consequences' })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(chatBody(api)).toBeUndefined()
  })

  it('an action that fails before any reply keeps the answer typed in its form', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    const group = await actionGroup()
    api.fail = (method, path) => method === 'POST' && path === '/api/campaigns/1/chat'
    await userEvent.click(within(group).getByRole('button', { name: '🎲 Consequences' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'What did the party do?' }), 'They freed Borin')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start' }))

    await waitFor(() => expect(box()).toHaveValue('They freed Borin'))
    await userEvent.click(within(await actionGroup()).getByRole('button', { name: '🎲 Consequences' }))
    expect(within(await screen.findByRole('dialog')).getByRole('textbox', { name: 'What did the party do?' })).toHaveValue(
      'They freed Borin',
    )
  })

  it('an action that fails before any reply puts the draft back', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    renderRoute('/campaigns/1/chat')
    const group = await actionGroup()
    await userEvent.type(box(), 'They burned it')
    api.fail = (method, path) => method === 'POST' && path === '/api/campaigns/1/chat'
    await userEvent.click(within(group).getByRole('button', { name: '🎲 Consequences' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Start' }))

    await waitFor(() => expect(box()).toHaveValue('They burned it'))
    expect(dmTurns()).toHaveLength(0)
    expect(await actionGroup()).toBeInTheDocument()
  })

  it('with Ollama down, Send, the quick buttons and the Prep actions wait for it (#99)', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.ollama = { ...api.ollama, state: 'stopped' }
    renderRoute('/campaigns/1/chat')
    await screen.findByRole('alert')

    await userEvent.type(box(), 'Who rules Alpha?{Enter}')

    expect(box()).toHaveValue('Who rules Alpha?')
    const send = screen.getByRole('button', { name: 'Send' })
    expect(send).toBeDisabled()
    expect(send).toHaveAccessibleDescription('Sending waits until Ollama is running.')
    expect(screen.getByRole('button', { name: /NPC/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Consequences/ })).toBeDisabled()
    expect(api.calls.some((call) => call.path === '/api/campaigns/1/chat')).toBe(false)
  })

  it('they come back once Ollama answers, without pressing Retry', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const api = fakeApi([campaign(1, 'Alpha')])
      api.ollama = { ...api.ollama, state: 'stopped' }
      renderRoute('/campaigns/1/chat')
      await screen.findByRole('alert')
      await userEvent.type(box(), 'Who rules Alpha?')
      expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

      api.ollama = { ...api.ollama, state: 'running' } // started outside LoreIQ
      await act(() => vi.advanceTimersByTimeAsync(OLLAMA_RECHECK_MS))

      await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
      expect(screen.queryByText(/Can't reach Ollama/)).not.toBeInTheDocument()
      expect(screen.queryByText('Sending waits until Ollama is running.')).not.toBeInTheDocument()
      expect(box()).toHaveValue('Who rules Alpha?')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a send that failed on Ollama clears once a recheck finds it running again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const api = fakeApi([campaign(1, 'Alpha')])
      renderRoute('/campaigns/1/chat')
      await screen.findByRole('group', { name: 'Quick buttons' })
      // Ollama stops after the page checked it: the send is what finds out.
      api.ollama = { ...api.ollama, state: 'stopped' }
      api.chatError = { status: 503, code: 'ollama_unavailable', message: "Can't reach Ollama." }
      await userEvent.type(box(), 'Who rules Alpha?{Enter}')
      await screen.findByText(/Can't reach Ollama\. Open the Ollama app/)
      expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

      api.ollama = { ...api.ollama, state: 'running' }
      api.chatError = null
      await act(() => vi.advanceTimersByTimeAsync(OLLAMA_RECHECK_MS))

      await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
      expect(screen.queryByText(/Can't reach Ollama/)).not.toBeInTheDocument()
      expect(box()).toHaveValue('Who rules Alpha?')
    } finally {
      vi.useRealTimers()
    }
  })

  it('with Ollama down, the banner starts it, and then clears', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.ollama = { ...api.ollama, state: 'stopped' }
    renderRoute('/campaigns/1/chat')

    const banner = await screen.findByRole('alert')
    expect(banner).toHaveTextContent("Can't reach Ollama")
    await userEvent.click(await within(banner).findByRole('button', { name: 'Start Ollama' }))

    await waitFor(() => expect(screen.queryByText(/Can't reach Ollama/)).not.toBeInTheDocument())
    expect(api.ollama.managed).toBe(true)
  })

  it('no Start on the banner where LoreIQ can\'t start Ollama', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.ollama = { ...api.ollama, state: 'stopped', can_start: false, control: 'not_installed' }
    renderRoute('/campaigns/1/chat')

    const banner = await screen.findByRole('alert')
    expect(banner).toHaveTextContent("Can't reach Ollama")
    await waitFor(() => expect(api.calls.some((call) => call.path === '/api/ollama')).toBe(true))
    expect(within(banner).queryByRole('button', { name: 'Start Ollama' })).not.toBeInTheDocument()
  })

  it('a failed start shows why on the banner', async () => {
    const api = fakeApi([campaign(1, 'Alpha')])
    api.ollama = { ...api.ollama, state: 'stopped' }
    api.ollamaStartError = {
      status: 502,
      code: 'ollama_start_failed',
      message: "Ollama didn't start (it exited with code 1).",
    }
    renderRoute('/campaigns/1/chat')

    const banner = await screen.findByRole('alert')
    await userEvent.click(await within(banner).findByRole('button', { name: 'Start Ollama' }))

    expect(await within(banner).findByText("Ollama didn't start (it exited with code 1).")).toBeInTheDocument()
    expect(banner).toHaveTextContent("Can't reach Ollama")
  })
})
