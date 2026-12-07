import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, entry, fakeApi } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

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
