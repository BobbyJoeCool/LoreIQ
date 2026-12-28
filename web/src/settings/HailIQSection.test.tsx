// Unit tests for HailIQ on the Settings screen: turning it on, its choices, and each state.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeApi, modelSettings } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

type Mode = 'Live' | 'Prep'
/** A mode's card, once Settings has loaded. */
const mode = (name: Mode) => screen.findByRole('group', { name })
/** One of a card's fields. */
const field = async (name: Mode, label: string) =>
  within(await mode(name)).findByRole('combobox', { name: label })
/** The HailIQ section. */
const section = () => screen.findByRole('region', { name: 'HailIQ' })

/** A fake API with HailIQ set up, and whatever else a test needs. */
function withHailIQ({ confirmed = false, live = {} } = {}) {
  const api = fakeApi()
  const base = modelSettings()
  api.models = modelSettings({
    hailiq: { ...base.hailiq, ready: true, confirmed },
    live: { ...base.live, ...live },
  })
  return api
}

/** The bodies and paths of every change sent. */
const puts = (api: ReturnType<typeof fakeApi>) =>
  api.calls.filter((call) => call.method === 'PUT').map(({ path, body }) => [path, body])

describe('HailIQ in Settings', () => {
  it('can’t be picked until it’s set up, and says how', async () => {
    const api = fakeApi()
    renderRoute('/settings')

    expect(await section()).toHaveTextContent(
      'Not set up. Add HAILIQ_BASE_URL and HAILIQ_KEY to .env on the Mac running LoreIQ, then restart LoreIQ.',
    )
    const hailiq = within(await field('Live', 'Answered by')).getByRole('option', { name: /HailIQ/ })
    expect(hailiq).toBeDisabled()
    expect(hailiq).toHaveTextContent('not set up')
    expect(screen.queryByRole('combobox', { name: 'Paid replies' })).not.toBeInTheDocument()
    expect(api.calls.some((call) => call.path === '/api/hailiq')).toBe(false)
  })

  it('asks once before it’s turned on, for both modes', async () => {
    const api = withHailIQ()
    renderRoute('/settings')

    await userEvent.selectOptions(await field('Live', 'Answered by'), 'hailiq')
    const dialog = await screen.findByRole('dialog', { name: 'Send notes to HailIQ?' })
    expect(dialog).toHaveTextContent('That includes DM-only notes.')
    expect(dialog).toHaveTextContent('may keep what\'s sent or train their models on it')
    expect(puts(api)).toEqual([])
    await userEvent.click(within(dialog).getByRole('button', { name: 'Turn on HailIQ' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await field('Live', 'Answered by')).toHaveValue('hailiq')
    expect(await field('Live', 'HailIQ alias')).toHaveValue('fast')

    await userEvent.selectOptions(await field('Prep', 'Answered by'), 'hailiq')
    expect(await field('Prep', 'HailIQ alias')).toHaveValue('smart')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(puts(api)).toEqual([
      ['/api/model-settings/live', { provider: 'hailiq', confirm_hailiq: true }],
      ['/api/model-settings/prep', { provider: 'hailiq' }],
    ])
  })

  it('changes nothing when the confirmation is cancelled, and asks again next time', async () => {
    const api = withHailIQ()
    renderRoute('/settings')

    await userEvent.selectOptions(await field('Prep', 'Answered by'), 'hailiq')
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(await field('Prep', 'Answered by')).toHaveValue('ollama')
    expect(puts(api)).toEqual([])
    await userEvent.selectOptions(await field('Prep', 'Answered by'), 'hailiq')
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('can’t be cancelled once the answer is being saved', async () => {
    const api = withHailIQ()
    renderRoute('/settings')
    await userEvent.selectOptions(await field('Live', 'Answered by'), 'hailiq')
    let release = () => {}
    api.holdOnly = (method) => method === 'PUT'
    api.hold = new Promise<void>((resolve) => (release = resolve))

    await userEvent.click(await screen.findByRole('button', { name: 'Turn on HailIQ' }))
    expect(await screen.findByRole('button', { name: 'Turning on…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    release()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await field('Live', 'Answered by')).toHaveValue('hailiq')
  })

  it('keeps the confirmation open with the reason when it can’t be saved', async () => {
    const api = withHailIQ()
    renderRoute('/settings')
    await userEvent.selectOptions(await field('Live', 'Answered by'), 'hailiq')
    api.fail = (method) => method === 'PUT'

    await userEvent.click(await screen.findByRole('button', { name: 'Turn on HailIQ' }))

    const dialog = screen.getByRole('dialog')
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Couldn't save: Boom.")
    expect(await field('Live', 'Answered by')).toHaveValue('ollama')
  })

  it('saves the paid replies and privacy choices, and explains each', async () => {
    const api = withHailIQ()
    renderRoute('/settings')
    const hailiq = within(await section())

    const paid = await hailiq.findByRole('combobox', { name: 'Paid replies' })
    expect(paid).toHaveDisplayValue('Free only')
    expect(paid).toHaveAccessibleDescription(/never cost money/)
    await userEvent.selectOptions(paid, 'Free first')
    expect(await hailiq.findByText('Saved.')).toBeInTheDocument()
    expect(paid).toHaveAccessibleDescription(/costs money.*spending caps still apply/)
    await userEvent.selectOptions(paid, 'Paid')
    await waitFor(() => expect(paid).toHaveAccessibleDescription(/every reply can cost money/))

    const privacy = hailiq.getByRole('combobox', { name: 'Who may answer' })
    expect(privacy).toHaveDisplayValue('Any provider')
    await userEvent.selectOptions(privacy, 'no-train')
    await waitFor(() => expect(privacy).toHaveAccessibleDescription(/don't train on what's sent/))
    expect(puts(api).map(([, body]) => body)).toEqual([
      { paid_replies: 'free-first' },
      { paid_replies: 'paid' },
      { privacy: 'no-train' },
    ])
  })

  it('says why a choice couldn’t be saved', async () => {
    const api = withHailIQ()
    renderRoute('/settings')
    const hailiq = within(await section())
    const paid = await hailiq.findByRole('combobox', { name: 'Paid replies' })
    api.fail = (method) => method === 'PUT'

    await userEvent.selectOptions(paid, 'Paid')

    expect(await hailiq.findByRole('alert')).toHaveTextContent("Couldn't save: Boom.")
    expect(paid).toHaveDisplayValue('Free only')
  })

  it('saves another alias, and resets the mode to Ollama', async () => {
    const api = withHailIQ({ confirmed: true, live: { provider: 'hailiq' } })
    renderRoute('/settings')
    const alias = await field('Live', 'HailIQ alias')
    await waitFor(() => expect(alias).toBeEnabled())

    await userEvent.selectOptions(alias, 'smart')
    const live = within(await mode('Live'))
    expect(await live.findByText('Saved.')).toBeInTheDocument()
    expect(alias).toHaveValue('smart')
    await userEvent.click(live.getByRole('button', { name: 'Reset to default' }))

    await waitFor(async () => expect(await field('Live', 'Answered by')).toHaveValue('ollama'))
    expect(live.queryByRole('combobox', { name: 'HailIQ alias' })).not.toBeInTheDocument()
    expect(puts(api).at(-1)?.[1]).toMatchObject({ provider: null, alias: null })
  })

  it('warns when HailIQ can’t be reached, still lets a mode use it, and Retry asks again', async () => {
    const api = withHailIQ({ confirmed: true })
    api.hailiq = { state: 'unavailable', message: "Can't reach HailIQ.", aliases: [] }
    renderRoute('/settings')

    const hailiq = within(await section())
    expect(await hailiq.findByRole('alert')).toHaveTextContent(
      "Can't reach HailIQ. Until that's fixed, Ollama answers for any mode set to HailIQ.",
    )
    await userEvent.selectOptions(await field('Live', 'Answered by'), 'hailiq')
    const alias = await field('Live', 'HailIQ alias')
    expect(alias).toBeDisabled()
    expect(alias).toHaveDisplayValue('fast')

    api.hailiq = { state: 'ok', message: null, aliases: ['fast', 'smart'] }
    await userEvent.click(hailiq.getByRole('button', { name: 'Retry' }))
    expect(await hailiq.findByText('Set up, and answering.')).toBeInTheDocument()
    expect(alias).toBeEnabled()
  })

  it('flags an alias HailIQ no longer has', async () => {
    withHailIQ({ confirmed: true, live: { provider: 'hailiq', alias: 'cheap' } })
    renderRoute('/settings')

    const live = within(await mode('Live'))
    expect(await live.findByRole('alert')).toHaveTextContent('HailIQ has no alias "cheap"')
    expect(await field('Live', 'HailIQ alias')).toHaveDisplayValue('cheap (not in HailIQ)')
  })

  it('says a missing Ollama model only stops the fallback', async () => {
    withHailIQ({ confirmed: true, live: { provider: 'hailiq', installed: false } })
    renderRoute('/settings')

    expect(await within(await mode('Live')).findByRole('alert')).toHaveTextContent(
      "Ollama can't step in for HailIQ",
    )
  })

  it('shows a paired phone the choices read-only', async () => {
    const api = withHailIQ({ confirmed: true, live: { provider: 'hailiq' } })
    api.device = 'paired'
    renderRoute('/settings')

    expect(await field('Live', 'Answered by')).toBeDisabled()
    expect(await screen.findByRole('combobox', { name: 'Paid replies' })).toBeDisabled()
    expect(await screen.findByText('Set up, and answering.')).toBeInTheDocument()
    expect(await field('Live', 'HailIQ alias')).toBeDisabled()
  })
})
