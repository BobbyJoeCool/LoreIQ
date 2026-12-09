// Unit tests for the campaign list: creating, editing, deleting, export and import.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, fakeApi } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

const list = () => screen.getByRole('list', { name: 'Campaigns' })

describe('the campaign list', () => {
  it('shows each campaign with its first description line and lore count', async () => {
    fakeApi([
      campaign(1, 'Zaonus', { description: 'A shattered world.\nSecond line.', lore_count: 12 }),
      campaign(2, 'Tidewatch', { lore_count: 1 }),
    ])
    renderRoute('/campaigns')

    const zaonus = (await screen.findByRole('link', { name: 'Zaonus' })).closest('li')!
    expect(within(zaonus).getByText('A shattered world.')).toBeInTheDocument()
    expect(within(zaonus).queryByText(/Second line/)).not.toBeInTheDocument()
    expect(within(zaonus).getByText('12 lore entries')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Zaonus' })).toHaveAttribute('href', '/campaigns/1/chat')
    expect(within(list()).getByText('1 lore entry')).toBeInTheDocument()
  })

  it('says when there are no campaigns', async () => {
    fakeApi()
    renderRoute('/campaigns')

    expect(await screen.findByText('No campaigns yet. Create one to get started.')).toBeInTheDocument()
  })

  it('shows a loading message while campaigns load', () => {
    const api = fakeApi()
    api.hold = new Promise(() => {})
    renderRoute('/campaigns')

    expect(screen.getByRole('status')).toHaveTextContent('Loading campaigns…')
  })

  it('shows the server banner instead of an empty list when the API is down', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.down = true
    renderRoute('/campaigns')

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Can't reach the LoreIQ server. Make sure it's running, then press Retry.",
    )
    expect(screen.queryByText(/No campaigns yet/)).not.toBeInTheDocument()

    api.down = false
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByRole('link', { name: 'Zaonus' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('creates a campaign, and the list updates', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns')
    await screen.findByRole('link', { name: 'Zaonus' })

    await userEvent.click(screen.getByRole('button', { name: 'New campaign' }))
    const dialog = screen.getByRole('dialog', { name: 'New campaign' })
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Tidewatch')
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: /Description/ }),
      'A port city.',
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create campaign' }))

    expect(await screen.findByRole('link', { name: 'Tidewatch' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.calls).toContainEqual({
      method: 'POST',
      path: '/api/campaigns',
      body: { name: 'Tidewatch', description: 'A port city.' },
    })
  })

  it("shows a duplicate name's error under the Name field and keeps the dialog open", async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns')
    await screen.findByRole('link', { name: 'Zaonus' })

    await userEvent.click(screen.getByRole('button', { name: 'New campaign' }))
    const dialog = screen.getByRole('dialog', { name: 'New campaign' })
    const name = within(dialog).getByRole('textbox', { name: 'Name' })
    await userEvent.type(name, 'zaonus')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create campaign' }))

    expect(await within(dialog).findByText('A campaign called "zaonus" already exists.')).toBeInTheDocument()
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveAccessibleDescription('A campaign called "zaonus" already exists.')

    await userEvent.type(name, '2')
    expect(within(dialog).queryByText(/already exists/)).not.toBeInTheDocument()
  })

  it('renames a campaign from its own dialog, filled in with its current values', async () => {
    const api = fakeApi([campaign(1, 'Zaonus', { description: 'A world.' })])
    renderRoute('/campaigns')

    await userEvent.click(await screen.findByRole('button', { name: 'Rename Zaonus' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit campaign' })
    const name = within(dialog).getByRole('textbox', { name: 'Name' })
    expect(name).toHaveValue('Zaonus')
    expect(within(dialog).getByRole('textbox', { name: /Description/ })).toHaveValue('A world.')

    await userEvent.clear(name)
    await userEvent.type(name, 'Zaonus Reborn')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('link', { name: 'Zaonus Reborn' })).toBeInTheDocument()
    expect(api.calls).toContainEqual({
      method: 'PATCH',
      path: '/api/campaigns/1',
      body: { name: 'Zaonus Reborn', description: 'A world.' },
    })
  })

  it('keeps a name longer than the cap when only the description changes (#97)', async () => {
    const long = 'L'.repeat(100) // named before names were capped at 60
    const api = fakeApi([campaign(1, long, { description: 'A world.' })])
    renderRoute('/campaigns')

    await userEvent.click(await screen.findByRole('button', { name: `Rename ${long}` }))
    const dialog = screen.getByRole('dialog', { name: 'Edit campaign' })
    const description = within(dialog).getByRole('textbox', { name: /Description/ })
    await userEvent.clear(description)
    await userEvent.type(description, 'A new world.')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.calls).toContainEqual({
      method: 'PATCH',
      path: '/api/campaigns/1',
      body: { description: 'A new world.' },
    })
  })

  it('Cancel closes the dialog without saving', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns')

    await userEvent.click(await screen.findByRole('button', { name: 'Rename Zaonus' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.calls.some((call) => call.method === 'PATCH')).toBe(false)
  })

  it('deletes a campaign only after its exact name is typed', async () => {
    const api = fakeApi([campaign(1, 'Zaonus', { lore_count: 12 }), campaign(2, 'Tidewatch')])
    renderRoute('/campaigns')

    await userEvent.click(await screen.findByRole('button', { name: 'Delete Zaonus' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete campaign' })
    expect(dialog).toHaveTextContent('Delete "Zaonus" and its 12 lore entries? This can\'t be undone.')
    const confirm = within(dialog).getByRole('button', { name: 'Delete campaign' })
    const typed = within(dialog).getByRole('textbox', { name: "Type the campaign's name to confirm" })

    expect(confirm).toBeDisabled()
    await userEvent.type(typed, 'zaonus')
    expect(confirm).toBeDisabled()
    await userEvent.clear(typed)
    await userEvent.type(typed, 'Zaonus')
    expect(confirm).toBeEnabled()

    await userEvent.click(confirm)

    await vi.waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Zaonus' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('link', { name: 'Tidewatch' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.calls).toContainEqual({ method: 'DELETE', path: '/api/campaigns/1', body: undefined })
  })

  it("leaves out the lore count when a campaign has none", async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns')

    await userEvent.click(await screen.findByRole('button', { name: 'Delete Zaonus' }))

    expect(screen.getByRole('dialog')).toHaveTextContent('Delete "Zaonus"? This can\'t be undone.')
  })

  it('keeps the delete dialog open with an explanation when the server is down', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns')
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Zaonus' }))
    const dialog = screen.getByRole('dialog')
    await userEvent.type(within(dialog).getByRole('textbox'), 'Zaonus')

    api.down = true
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete campaign' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      "Can't reach the LoreIQ server. Make sure it's running, then try again.",
    )
    expect(within(dialog).getByRole('button', { name: 'Delete campaign' })).toBeEnabled()
  })

  it('offers delete only on the Mac (D72)', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.device = 'paired'
    renderRoute('/campaigns')

    await screen.findByRole('link', { name: 'Zaonus' })
    expect(screen.getByRole('button', { name: 'Rename Zaonus' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete Zaonus' })).not.toBeInTheDocument()
    expect(screen.getByText('Campaigns can be deleted only on the Mac running LoreIQ.')).toBeInTheDocument()
  })

  it('offers each campaign as a download on the Mac (D157)', async () => {
    fakeApi([campaign(1, 'Zaonus'), campaign(2, 'Tidewatch')])
    renderRoute('/campaigns')

    const download = await screen.findByRole('link', { name: 'Download Zaonus' })
    expect(download).toHaveAttribute('href', '/api/campaigns/1/export')
    expect(download).toHaveAttribute('download')
    expect(screen.getByRole('link', { name: 'Download Tidewatch' })).toHaveAttribute(
      'href',
      '/api/campaigns/2/export',
    )
  })

  it('imports a downloaded file as a new campaign (D159)', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns')
    await screen.findByRole('link', { name: 'Zaonus' })
    const text = JSON.stringify({ format: 'loreiq-campaign', version: 1, campaign: { name: 'Zaonus' } })

    await userEvent.upload(
      screen.getByLabelText('Campaign file to import'),
      new File([text], 'loreiq-zaonus.json', { type: 'application/json' }),
    )

    expect(await screen.findByRole('status')).toHaveTextContent('Imported “Zaonus (imported)”.')
    expect(await screen.findByRole('link', { name: 'Zaonus (imported)' })).toBeInTheDocument()
    const call = api.calls.find((item) => item.path === '/api/campaigns/import')
    expect(call).toMatchObject({ method: 'POST', body: { format: 'loreiq-campaign' } })
  })

  it("says why a file couldn't be imported, and imports nothing", async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns')
    await screen.findByRole('link', { name: 'Zaonus' })

    await userEvent.upload(
      screen.getByLabelText('Campaign file to import'),
      new File(['not json'], 'notes.json', { type: 'application/json' }),
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't import notes.json: That file isn't a LoreIQ campaign export.",
    )
    expect(within(list()).getAllByRole('listitem')).toHaveLength(1)
  })

  it("says so when the server can't be reached during an import", async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns')
    await screen.findByRole('link', { name: 'Zaonus' })
    api.down = true

    await userEvent.upload(
      screen.getByLabelText('Campaign file to import'),
      new File(['{}'], 'a.json', { type: 'application/json' }),
    )

    expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach the LoreIQ server.")
  })

  it('offers download and import only on the Mac (D159)', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    api.device = 'paired'
    renderRoute('/campaigns')

    await screen.findByRole('link', { name: 'Zaonus' })
    expect(screen.queryByRole('link', { name: 'Download Zaonus' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Import campaign' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Campaign file to import')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New campaign' })).toBeInTheDocument()
  })
})
