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

  it('has no switcher or tabs outside a campaign', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns')

    await screen.findByRole('link', { name: 'Zaonus' })
    expect(screen.queryByRole('button', { name: /Switch campaign/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  })

  it('shows "Page not found" for an unknown path', () => {
    fakeApi()
    renderRoute('/nowhere/at/all')

    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: "Go to LoreIQ's start page" })).toHaveAttribute('href', '/')
  })
})
