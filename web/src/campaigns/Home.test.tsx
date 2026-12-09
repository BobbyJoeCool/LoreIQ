// Unit tests for the start page: opening the last campaign, and first run.
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, fakeApi } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the start page', () => {
  it('opens the most recently opened campaign (the first the API lists)', async () => {
    fakeApi([campaign(7, 'Zaonus'), campaign(3, 'Tidewatch')])
    const app = renderRoute('/')

    await screen.findByRole('textbox', { name: 'Message the Co-DM' })
    expect(app.path()).toBe('/campaigns/7/chat')
  })

  it('shows the first-run screen when there are no campaigns', async () => {
    fakeApi()
    renderRoute('/')

    expect(await screen.findByRole('heading', { name: 'Welcome to LoreIQ' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Name your first campaign' })).toBeInTheDocument()
  })

  it('first run creates the campaign and goes straight to its chat', async () => {
    const api = fakeApi()
    const app = renderRoute('/')

    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), '  Zaonus ')
    await userEvent.click(screen.getByRole('button', { name: 'Create campaign' }))

    await screen.findByRole('textbox', { name: 'Message the Co-DM' })
    expect(app.path()).toBe('/campaigns/1/chat')
    expect(api.calls).toContainEqual({
      method: 'POST',
      path: '/api/campaigns',
      body: { name: 'Zaonus', description: '' },
    })
  })

  it('shows a loading message while campaigns load', async () => {
    const api = fakeApi()
    api.hold = new Promise(() => {})
    renderRoute('/')

    expect(screen.getByRole('status')).toHaveTextContent('Loading campaigns…')
  })

  it("shows the server banner, not an empty first run, when the API can't be reached", async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.down = true
    const app = renderRoute('/')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Can't reach the LoreIQ server. Make sure it's running, then press Retry.",
    )
    expect(screen.queryByRole('heading', { name: 'Welcome to LoreIQ' })).not.toBeInTheDocument()

    api.down = false
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await screen.findByRole('textbox', { name: 'Message the Co-DM' })
    expect(app.path()).toBe('/campaigns/1/chat')
  })

  it("waits for the server's current order instead of using this tab's cached one", async () => {
    const api = fakeApi([campaign(1, 'Zaonus'), campaign(2, 'Tidewatch')])
    const app = renderRoute('/campaigns/1/chat')
    await screen.findByRole('button', { name: 'Switch campaign, current: Zaonus' })

    // Another device opens Tidewatch; this tab's cached list still has Zaonus first.
    api.campaigns.reverse()
    await act(() => app.router.navigate('/'))

    await vi.waitFor(() => expect(app.path()).toBe('/campaigns/2/chat'))
    // Opening is recorded by an effect just after the page changes.
    const opened = () => api.calls.filter((call) => call.path.endsWith('/open')).map((call) => call.path)
    await vi.waitFor(() => expect(opened()).toEqual(['/api/campaigns/1/open', '/api/campaigns/2/open']))
  })

  it('keeps a half-filled first-run form through a background refresh', async () => {
    const api = fakeApi()
    const app = renderRoute('/')
    const name = await screen.findByRole('textbox', { name: 'Name' })
    await userEvent.type(name, 'Zaon')

    // What TanStack Query does when the tab regains focus; the reply is slow.
    let release!: () => void
    api.hold = new Promise((resolve) => (release = resolve))
    let refreshing!: Promise<void>
    act(() => {
      refreshing = app.queryClient.refetchQueries()
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(screen.getByRole('textbox', { name: 'Name' })).toBe(name)

    api.hold = null
    release()
    await act(() => refreshing)

    expect(screen.getByRole('textbox', { name: 'Name' })).toBe(name)
    expect(name).toHaveValue('Zaon')
  })
})
