// Unit tests for a lore entry's page: its parts, links, vault notes and Delete.
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, entry, fakeApi } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

const borin = () =>
  entry(7, 1, 'Borin', {
    aliases: ['the Smith', 'Bo'],
    tags: ['dwarf'],
    fields: [
      { key: 'Race', value: 'Dwarf' },
      { key: 'Voice', value: 'Gravelly' },
    ],
    dm_only: true,
    body: '# History\n\nForged the **Crown**.\n\n<img src=x onerror="alert(1)"><script>alert(2)</script>',
  })

describe('a lore entry', () => {
  it('shows its name, type, aliases, tags and DM-only badge', async () => {
    fakeApi([campaign(1, 'Zaonus')], [borin()])
    renderRoute('/campaigns/1/lore/7')

    expect(await screen.findByRole('heading', { level: 2, name: 'Borin' })).toBeInTheDocument()
    expect(screen.getByText('NPC')).toBeInTheDocument()
    expect(screen.getByText('DM only')).toBeInTheDocument()
    expect(screen.getByText('Also known as the Smith, Bo')).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Tags' })).getByText('dwarf')).toBeInTheDocument()
  })

  it('shows the fields as a table, in order', async () => {
    fakeApi([campaign(1, 'Zaonus')], [borin()])
    renderRoute('/campaigns/1/lore/7')

    const table = await screen.findByRole('table', { name: 'Fields' })
    expect(within(table).getAllByRole('row').map((row) => row.textContent)).toEqual([
      'RaceDwarf',
      'VoiceGravelly',
    ])
  })

  it('renders the notes as Markdown, and never raw HTML', async () => {
    fakeApi([campaign(1, 'Zaonus')], [borin()])
    renderRoute('/campaigns/1/lore/7')

    expect(await screen.findByRole('heading', { level: 1, name: 'History' })).toBeInTheDocument()
    expect(screen.getByText('Crown').tagName).toBe('STRONG')
    expect(document.body.querySelector('img')).toBeNull()
    expect(document.body.querySelector('script')).toBeNull()
  })

  it('says when there are no notes', async () => {
    fakeApi([campaign(1, 'Zaonus')], [entry(7, 1, 'Borin')])
    renderRoute('/campaigns/1/lore/7')

    expect(await screen.findByText('No notes yet.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('links to its editor and back to the list', async () => {
    fakeApi([campaign(1, 'Zaonus')], [borin()])
    renderRoute('/campaigns/1/lore/7')

    expect(await screen.findByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/campaigns/1/lore/7/edit')
    expect(screen.getByRole('link', { name: '← All lore' })).toHaveAttribute('href', '/campaigns/1/lore')
  })

  it('deletes after one confirmation and returns to the list', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')], [borin(), entry(8, 1, 'Mira')])
    const app = renderRoute('/campaigns/1/lore/7')

    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete entry' })
    expect(dialog).toHaveTextContent('Delete "Borin"? This can\'t be undone.')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete entry' }))

    await screen.findByRole('link', { name: 'Mira' })
    expect(app.path()).toBe('/campaigns/1/lore')
    expect(screen.queryByRole('link', { name: 'Borin' })).not.toBeInTheDocument()
    expect(api.calls).toContainEqual({ method: 'DELETE', path: '/api/campaigns/1/lore/7', body: undefined })
  })

  it('Cancel keeps the entry', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')], [borin()])
    renderRoute('/campaigns/1/lore/7')

    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false)
  })

  it('keeps the dialog open with an explanation when deleting fails', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')], [borin()])
    renderRoute('/campaigns/1/lore/7')
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    api.down = true
    await userEvent.click(screen.getByRole('button', { name: 'Delete entry' }))

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
      "Can't reach the LoreIQ server.",
    )
  })

  it.each([
    ['from another campaign', '/campaigns/1/lore/9'],
    ['that does not exist', '/campaigns/1/lore/99'],
    ['with a bad id', '/campaigns/1/lore/abc'],
  ])('says "Entry not found" for an entry %s', async (_, path) => {
    fakeApi([campaign(1, 'Zaonus'), campaign(2, 'Tidewatch')], [entry(9, 2, 'Harbormaster')])
    renderRoute(path)

    expect(await screen.findByRole('heading', { name: 'Entry not found' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to the lore' })).toHaveAttribute('href', '/campaigns/1/lore')
  })

  it('shows the server banner when the entry cannot load', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')], [borin()])
    api.fail = (_, path) => path === '/api/campaigns/1/lore/7'
    renderRoute('/campaigns/1/lore/7')

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong')
  })
})
