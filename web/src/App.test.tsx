// Unit tests for the app shell: the header, its tabs and the routes.
import { act, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, entry, fakeApi } from './test/fakeApi'
import { renderRoute } from './test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('App shell and routes', () => {
  it('shows the LoreIQ header, linking to the start page', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns')

    const heading = screen.getByRole('heading', { level: 1, name: 'LoreIQ' })
    expect(within(heading).getByRole('link')).toHaveAttribute('href', '/')
    await screen.findByRole('link', { name: 'Zaonus' })
  })

  it("shows a campaign's chat in the main area, with its switcher and tabs", async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/chat')

    expect(screen.getByRole('main')).toContainElement(
      await screen.findByRole('textbox', { name: 'Message the Co-DM' }),
    )
    expect(
      await screen.findByRole('button', { name: 'Switch campaign, current: Zaonus' }),
    ).toBeInTheDocument()
    const tabs = screen.getByRole('navigation', { name: 'Campaign sections' })
    expect(within(tabs).getByRole('link', { name: 'Chat' })).toHaveAttribute('aria-current', 'page')
    expect(within(tabs).getByRole('link', { name: 'Lore' })).toHaveAttribute('href', '/campaigns/1/lore')
  })

  it('marks the Lore tab current on every lore screen', async () => {
    fakeApi([campaign(1, 'Zaonus')], [entry(5, 1, 'Borin')])
    renderRoute('/campaigns/1/lore/5')

    await screen.findByRole('heading', { level: 2, name: 'Borin' })
    const tabs = screen.getByRole('navigation', { name: 'Campaign sections' })
    expect(within(tabs).getByRole('link', { name: 'Lore' })).toHaveAttribute('aria-current', 'page')
    expect(within(tabs).getByRole('link', { name: 'Chat' })).not.toHaveAttribute('aria-current')
  })

  it('compacts the header on the Live screen only, keeping Settings by name (D107)', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    const app = renderRoute('/campaigns/1/live')

    const header = screen.getByRole('banner')
    expect(header).toHaveAttribute('data-compact')
    expect(within(header).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings')

    await act(() => app.router.navigate('/campaigns/1/chat'))
    await screen.findByRole('textbox', { name: 'Message the Co-DM' })
    expect(screen.getByRole('banner')).not.toHaveAttribute('data-compact')
  })

  it('opens a campaign at its chat', async () => {
    fakeApi([campaign(4, 'Zaonus')])
    const app = renderRoute('/campaigns/4')

    await screen.findByRole('textbox', { name: 'Message the Co-DM' })
    expect(app.path()).toBe('/campaigns/4/chat')
  })

  it('keeps the last-opened campaign\'s switcher and tabs outside a campaign (#98)', async () => {
    // The list comes newest-opened first: Tidewatch was opened last.
    fakeApi([campaign(2, 'Tidewatch'), campaign(1, 'Zaonus')])
    renderRoute('/settings')

    expect(await screen.findByRole('button', { name: 'Switch campaign, current: Tidewatch' })).toBeInTheDocument()
    const tabs = screen.getByRole('navigation', { name: 'Campaign sections' })
    expect(within(tabs).getByRole('link', { name: 'Chat' })).toHaveAttribute('href', '/campaigns/2/chat')
    expect(within(tabs).getByRole('link', { name: 'Lore' })).toHaveAttribute('href', '/campaigns/2/lore')
  })

  it('keeps them on the Campaigns list too', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns')

    await screen.findByRole('link', { name: 'Zaonus' })
    expect(screen.getByRole('button', { name: 'Switch campaign, current: Zaonus' })).toBeInTheDocument()
  })

  it('has no switcher or tabs before the first campaign', async () => {
    fakeApi()
    renderRoute('/settings')

    await screen.findByRole('heading', { name: 'Settings' })
    expect(screen.queryByRole('button', { name: /Switch campaign/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Campaign sections' })).not.toBeInTheDocument()
  })

  it('shows "Page not found" for an unknown path', () => {
    fakeApi()
    renderRoute('/nowhere/at/all')

    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: "Go to LoreIQ's start page" })).toHaveAttribute('href', '/')
  })

  it('shows a device that isn’t paired how to pair, and nothing else (D110)', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.device = 'unpaired'
    renderRoute('/campaigns/1/chat')

    expect(await screen.findByRole('heading', { name: 'Pair this device' })).toBeInTheDocument()
    expect(screen.getByText(/open Settings/)).toBeInTheDocument()
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Message the Co-DM' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('says when the pairing link was out of date', async () => {
    const api = fakeApi()
    api.device = 'unpaired'
    renderRoute('/?pairing=expired')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That pairing link is out of date: scan the QR code again.',
    )
  })

  it('switches to the pairing screen when the Mac unpairs this device mid-session', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.device = 'paired'
    const app = renderRoute('/campaigns')
    await screen.findByRole('link', { name: 'Zaonus' })

    api.device = 'unpaired'
    await act(() => app.router.navigate('/campaigns/1/lore'))

    expect(await screen.findByRole('heading', { name: 'Pair this device' })).toBeInTheDocument()
  })
})
