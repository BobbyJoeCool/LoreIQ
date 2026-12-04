import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, fakeApi } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a campaign route', () => {
  it('records the campaign as opened once it has loaded', async () => {
    const api = fakeApi([campaign(2, 'Zaonus')])
    renderRoute('/campaigns/2/chat')

    await screen.findByRole('textbox', { name: 'Message the Co-DM' })
    await vi.waitFor(() =>
      expect(api.calls.filter((call) => call.path === '/api/campaigns/2/open')).toEqual([
        { method: 'POST', path: '/api/campaigns/2/open', body: undefined },
      ]),
    )
  })

  it('shows "Campaign not found" for an id that does not exist, and does not open it', async () => {
    const api = fakeApi([campaign(2, 'Zaonus')])
    renderRoute('/campaigns/99/chat')

    expect(await screen.findByRole('heading', { name: 'Campaign not found' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'See all campaigns' })).toHaveAttribute(
      'href',
      '/campaigns',
    )
    expect(api.calls.some((call) => call.path.endsWith('/open'))).toBe(false)
  })

  it.each(['abc', '0', '-1', '1.5'])('treats /campaigns/%s as not found without asking the API', (id) => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    renderRoute(`/campaigns/${id}/chat`)

    expect(screen.getByRole('heading', { name: 'Campaign not found' })).toBeInTheDocument()
    expect(api.calls.some((call) => call.path.startsWith('/api/campaigns/'))).toBe(false)
  })

  it('shows the server banner with Retry when the campaign cannot load', async () => {
    const api = fakeApi([campaign(2, 'Zaonus')])
    api.down = true
    renderRoute('/campaigns/2/chat')

    expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach the LoreIQ server.")

    api.down = false
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByRole('textbox', { name: 'Message the Co-DM' })).toBeInTheDocument()
  })
})
