// Unit tests for the campaign switcher in the header.
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, fakeApi } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

const campaigns = [campaign(1, 'Zaonus'), campaign(2, 'Tidewatch'), campaign(3, 'Ashfall')]

async function openSwitcher() {
  const button = await screen.findByRole('button', { name: 'Switch campaign, current: Zaonus' })
  await userEvent.click(button)
  return button
}

describe('the campaign switcher', () => {
  it('lists the other campaigns, then "All campaigns…"', async () => {
    fakeApi(campaigns)
    renderRoute('/campaigns/1/chat')

    const button = await openSwitcher()

    expect(button).toHaveAttribute('aria-expanded', 'true')
    const list = screen.getByRole('list')
    expect(within(list).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Tidewatch',
      'Ashfall',
      'All campaigns…',
    ])
    expect(within(list).getByRole('link', { name: 'All campaigns…' })).toHaveAttribute(
      'href',
      '/campaigns',
    )
  })

  it('switches to another campaign in the same section, and closes', async () => {
    fakeApi(campaigns)
    const app = renderRoute('/campaigns/1/chat')

    await openSwitcher()
    await userEvent.click(screen.getByRole('link', { name: 'Tidewatch' }))

    expect(app.path()).toBe('/campaigns/2/chat')
    expect(
      await screen.findByRole('button', { name: 'Switch campaign, current: Tidewatch' }),
    ).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('link', { name: 'All campaigns…' })).not.toBeInTheDocument()
  })

  it('closes on Escape and gives focus back to the button', async () => {
    fakeApi(campaigns)
    renderRoute('/campaigns/1/chat')

    const button = await openSwitcher()
    await userEvent.tab()
    await userEvent.keyboard('{Escape}')

    expect(screen.queryByRole('link', { name: 'Tidewatch' })).not.toBeInTheDocument()
    expect(button).toHaveFocus()
  })

  it('closes on a click outside it', async () => {
    fakeApi(campaigns)
    renderRoute('/campaigns/1/chat')

    await openSwitcher()
    await userEvent.click(screen.getByRole('main'))

    expect(screen.queryByRole('link', { name: 'Tidewatch' })).not.toBeInTheDocument()
  })

  it('offers only "All campaigns…" when there is one campaign', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/chat')

    await openSwitcher()

    expect(within(screen.getByRole('list')).getAllByRole('link')).toHaveLength(1)
  })

  it('updates when a campaign is renamed elsewhere in the app', async () => {
    fakeApi(campaigns)
    renderRoute('/campaigns/1/chat')
    await openSwitcher()

    await userEvent.click(screen.getByRole('link', { name: 'All campaigns…' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Rename Tidewatch' }))
    const name = within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Name' })
    await userEvent.clear(name)
    await userEvent.type(name, 'Tidewatch Isles{Enter}')
    await userEvent.click(await screen.findByRole('link', { name: 'Zaonus' }))
    await openSwitcher()

    expect(screen.getByRole('link', { name: 'Tidewatch Isles' })).toBeInTheDocument()
  })

  it('keeps the Lore section, going to the other campaign\'s lore list', async () => {
    fakeApi(campaigns)
    const app = renderRoute('/campaigns/1/lore')

    await openSwitcher()
    await userEvent.click(screen.getByRole('link', { name: 'Tidewatch' }))

    expect(app.path()).toBe('/campaigns/2/lore')
  })
})
