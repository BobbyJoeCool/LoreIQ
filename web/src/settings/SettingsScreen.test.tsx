// Unit tests for the Settings screen: each mode's model and keep-alive, saving, and its error states.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, fakeApi, modelSettings } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

const GB = 1_000_000_000
const mode = (name: 'Live' | 'Prep') => screen.findByRole('group', { name })
const modelOf = async (name: 'Live' | 'Prep') =>
  within(await mode(name)).getByRole('combobox', { name: 'Model' })
const keepAliveOf = async (name: 'Live' | 'Prep') =>
  within(await mode(name)).getByRole('combobox', { name: 'Keep loaded after use' })

describe('the Settings screen', () => {
  it('is reached from the header on any screen', async () => {
    fakeApi([campaign(1, 'Alpha')])
    const app = renderRoute('/campaigns/1/chat')
    await userEvent.click(await screen.findByRole('link', { name: 'Settings' }))
    expect(app.path()).toBe('/settings')
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument()
  })

  it('shows each mode’s model and keep-alive, with the installed models to pick from', async () => {
    fakeApi()
    renderRoute('/settings')

    expect(await modelOf('Live')).toHaveValue('fake-small:latest')
    expect(await modelOf('Prep')).toHaveValue('fake-model:latest')
    expect(await keepAliveOf('Live')).toHaveDisplayValue('30 minutes')
    expect(await keepAliveOf('Prep')).toHaveDisplayValue('5 minutes')
    const options = within(await modelOf('Live')).getAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual([
      'fake-model:latest (8.0 GB, 12B)',
      'fake-small:latest (3.0 GB, 4B), recommended',
    ])
    const live = await mode('Live')
    expect(within(live).getByText(/Context window: 4,096 tokens \(set in \.env\)/)).toBeInTheDocument()
    expect(within(live).queryByRole('button', { name: 'Reset to default' })).not.toBeInTheDocument()
    expect(screen.getByText(/Both models together need about 12 GB/)).toBeInTheDocument()
  })

  it('saves a new Live model at once, leaving Prep alone', async () => {
    const api = fakeApi()
    renderRoute('/settings')

    await userEvent.selectOptions(await modelOf('Live'), 'fake-model:latest')

    expect(await within(await mode('Live')).findByText('Saved.')).toBeInTheDocument()
    expect(api.calls.find((call) => call.method === 'PUT')).toEqual({
      method: 'PUT',
      path: '/api/model-settings/live',
      body: { model: 'fake-model:latest' },
    })
    expect(await modelOf('Live')).toHaveValue('fake-model:latest')
    expect(await modelOf('Prep')).toHaveValue('fake-model:latest')
    expect(within(await mode('Prep')).queryByText('Saved.')).not.toBeInTheDocument()
  })

  it('keeps both modes’ changes when the second starts before the first is answered', async () => {
    const api = fakeApi()
    // The first save's answer is held back until the second is underway, so it
    // describes the state from before the second change.
    const inner = globalThis.fetch
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let first = true
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init: RequestInit = {}) => {
        const response = await inner(input, init)
        if (init.method === 'PUT' && first) {
          first = false
          await held
        }
        return response
      }),
    )
    renderRoute('/settings')

    await userEvent.selectOptions(await modelOf('Live'), 'fake-model:latest')
    await userEvent.selectOptions(await keepAliveOf('Prep'), '1 hour')
    release()

    expect(await within(await mode('Prep')).findByText('Saved.')).toBeInTheDocument()
    await waitFor(() => expect(api.calls.filter((call) => call.method === 'PUT')).toHaveLength(2))
    expect(await modelOf('Live')).toHaveValue('fake-model:latest')
    expect(await keepAliveOf('Prep')).toHaveDisplayValue('1 hour')
  })

  it('saves a keep-alive, and resets the mode to its defaults', async () => {
    const api = fakeApi()
    renderRoute('/settings')

    await userEvent.selectOptions(await keepAliveOf('Prep'), '1 hour')
    const prep = await mode('Prep')
    await userEvent.click(await within(prep).findByRole('button', { name: 'Reset to default' }))

    await waitFor(() =>
      expect(within(prep).queryByRole('button', { name: 'Reset to default' })).not.toBeInTheDocument(),
    )
    expect(await keepAliveOf('Prep')).toHaveDisplayValue('5 minutes')
    const puts = api.calls.filter((call) => call.method === 'PUT').map((call) => call.body)
    expect(puts).toEqual([{ keep_alive: '1h' }, { model: null, keep_alive: null, provider: null, alias: null }])
  })

  it('flags a chosen model that isn’t installed and offers it until another is picked', async () => {
    const api = fakeApi()
    api.models = modelSettings({
      live: { ...modelSettings().live, model: 'phi4-mini', default_model: 'phi4-mini', installed: false },
    })
    renderRoute('/settings')

    expect(await modelOf('Live')).toHaveDisplayValue('phi4-mini (not installed)')
    const live = await mode('Live')
    expect(within(live).getByRole('alert')).toHaveTextContent(
      '"phi4-mini" isn\'t installed, so Live can\'t answer. Pick an installed model, or run ollama pull phi4-mini.',
    )

    await userEvent.selectOptions(await modelOf('Live'), 'fake-small:latest')
    await waitFor(() => expect(within(live).queryByRole('alert')).not.toBeInTheDocument())
    expect(within(await modelOf('Live')).queryByText(/not installed/)).not.toBeInTheDocument()
  })

  it('warns when the two models may not fit in memory together', async () => {
    const api = fakeApi()
    api.models = modelSettings({ memory: { needed: 20 * GB, limit: 12 * GB, total: 16 * GB, fits: false } })
    renderRoute('/settings')

    expect(await screen.findByText(/These two models may not fit in memory together/)).toHaveAttribute(
      'role',
      'alert',
    )
  })

  it('says when Ollama is down, keeps the models fixed, and still lets keep-alives change', async () => {
    const api = fakeApi()
    api.models = modelSettings({ ollama: 'unavailable', models: [], memory: null })
    renderRoute('/settings')

    expect(await screen.findByText(/Can't reach Ollama, so the installed models can't be listed/)).toBeInTheDocument()
    expect(await modelOf('Live')).toBeDisabled()
    expect(await modelOf('Live')).toHaveDisplayValue('fake-small')
    expect(await keepAliveOf('Live')).toBeEnabled()

    api.models = modelSettings()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(async () => expect(await modelOf('Live')).toBeEnabled())
  })

  it('shows why a change couldn’t be saved', async () => {
    const api = fakeApi()
    renderRoute('/settings')
    await modelOf('Live')
    api.fail = (method) => method === 'PUT'

    await userEvent.selectOptions(await keepAliveOf('Live'), '2 hours')

    expect(await within(await mode('Live')).findByRole('alert')).toHaveTextContent("Couldn't save: Boom.")
  })

  it('says when the LoreIQ server can’t be reached', async () => {
    const api = fakeApi()
    api.down = true
    renderRoute('/settings')
    expect(await screen.findByText(/Can't reach the LoreIQ server/)).toBeInTheDocument()
  })

  it('shows a paired phone each mode’s models read-only, without phone access (D113)', async () => {
    const api = fakeApi()
    api.device = 'paired'
    api.models = modelSettings({ live: { ...modelSettings().live, keep_alive: '1h' } })
    renderRoute('/settings')

    expect(await screen.findByText('Change these on the Mac running LoreIQ.')).toBeInTheDocument()
    expect(await modelOf('Live')).toBeDisabled()
    expect(await keepAliveOf('Live')).toBeDisabled()
    expect(await keepAliveOf('Live')).toHaveDisplayValue('1 hour')
    expect(screen.queryByRole('button', { name: 'Reset to default' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Phone access' })).not.toBeInTheDocument()
  })

  it('tells the Mac how to turn LAN access on while it’s off', async () => {
    fakeApi()
    renderRoute('/settings')

    const section = await screen.findByRole('region', { name: 'Phone access' })
    expect(await within(section).findByText(/LAN access is off/)).toHaveTextContent('loreiq --lan')
    expect(screen.queryByText('Change these on the Mac running LoreIQ.')).not.toBeInTheDocument()
  })

  it('shows the Mac a pairing QR code for each phone address (D114)', async () => {
    const api = fakeApi()
    api.lan = {
      enabled: true,
      port: 8000,
      address_url: 'http://192.168.1.20:8000',
      name_url: 'http://Bobs-Mac.local:8000',
      address_qr_svg: '<svg><!-- ip pairing 0 --></svg>',
      name_qr_svg: '<svg><!-- name pairing 0 --></svg>',
    }
    renderRoute('/settings')

    const section = await screen.findByRole('region', { name: 'Phone access' })
    const byIp = await within(section).findByRole('img', {
      name: 'QR code that pairs a phone and opens http://192.168.1.20:8000',
    })
    expect(byIp.getAttribute('src')).toBe(
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg><!-- ip pairing 0 --></svg>')}`,
    )
    const byName = within(section).getByRole('img', {
      name: 'QR code that pairs a phone and opens http://Bobs-Mac.local:8000',
    })
    expect(byName.getAttribute('src')).toContain(encodeURIComponent('name pairing 0'))
    expect(within(section).getByText('http://192.168.1.20:8000')).toBeInTheDocument()
    expect(within(section).getByText('http://Bobs-Mac.local:8000')).toBeInTheDocument()
    expect(within(section).getByText(/scan the other code too to use both/)).toBeInTheDocument()
  })

  it('says when the Mac has no network address for a phone to reach', async () => {
    const api = fakeApi()
    api.lan = {
      enabled: true,
      port: 8000,
      address_url: null,
      name_url: 'http://Bobs-Mac.local:8000',
      address_qr_svg: null,
      name_qr_svg: '<svg><!-- name pairing 0 --></svg>',
    }
    renderRoute('/settings')

    const section = await screen.findByRole('region', { name: 'Phone access' })
    expect(await within(section).findByRole('alert')).toHaveTextContent(/no network address right now/)
    expect(within(section).getAllByRole('img')).toHaveLength(1)
  })

  it('unpairs every device after confirming, with a new QR code', async () => {
    const api = fakeApi()
    api.lan = {
      enabled: true,
      port: 8000,
      address_url: 'http://192.168.1.20:8000',
      name_url: null,
      address_qr_svg: '<svg><!-- ip pairing 0 --></svg>',
      name_qr_svg: null,
    }
    renderRoute('/settings')

    await userEvent.click(await screen.findByRole('button', { name: 'Unpair all devices' }))
    const dialog = screen.getByRole('dialog', { name: 'Unpair all devices' })
    expect(dialog).toHaveTextContent(/has to scan the new QR code/)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Unpair all devices' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.calls.some((call) => call.method === 'POST' && call.path === '/api/lan/unpair')).toBe(true)
    expect(screen.getByRole('img').getAttribute('src')).toContain(encodeURIComponent('ip pairing 1'))
  })
})
