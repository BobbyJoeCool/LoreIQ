// Unit tests for the lore list: search, filters and the entries shown.
import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, entry, fakeApi } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

const world = () => [
  entry(1, 1, 'Borin', {
    aliases: ['the Smith'],
    tags: ['dwarf', 'tavern'],
    body: '\nA dwarf smith.\nOwes money.',
    dm_only: true,
  }),
  entry(2, 1, 'Mira', { tags: ['tavern'] }),
  entry(3, 1, 'Stonehold', { type: 'location', tags: ['dwarf'] }),
  entry(4, 2, 'Harbormaster'),
]

const groupNames = () => screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'))
const entryNames = () =>
  screen.getAllByRole('listitem').flatMap((item) => {
    const link = within(item).queryByRole('link')
    return link ? [link.textContent] : []
  })

describe('the lore list', () => {
  it("groups the campaign's entries by type, in the pack's order", async () => {
    fakeApi([campaign(1, 'Zaonus'), campaign(2, 'Tidewatch')], world())
    renderRoute('/campaigns/1/lore')

    await screen.findByRole('link', { name: 'Borin' })
    expect(groupNames()).toEqual(['NPC', 'Location'])
    expect(entryNames()).toEqual(['Borin', 'Mira', 'Stonehold'])
    expect(screen.queryByText('Harbormaster')).not.toBeInTheDocument()
  })

  it('shows each entry with its aliases, first line, tags and DM-only badge', async () => {
    fakeApi([campaign(1, 'Zaonus')], world())
    renderRoute('/campaigns/1/lore')

    const borin = (await screen.findByRole('link', { name: 'Borin' })).closest('li')!
    expect(borin).toHaveTextContent('Also known as the Smith')
    expect(borin).toHaveTextContent('A dwarf smith.')
    expect(borin).not.toHaveTextContent('Owes money.')
    expect(within(borin).getByText('DM only')).toBeInTheDocument()
    expect(within(within(borin).getByRole('list', { name: 'Tags' })).getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByRole('link', { name: 'Borin' })).toHaveAttribute('href', '/campaigns/1/lore/1')
  })

  it('searches names and aliases as you type, keeping the search in the URL', async () => {
    fakeApi([campaign(1, 'Zaonus')], world())
    const app = renderRoute('/campaigns/1/lore')
    await screen.findByRole('link', { name: 'Borin' })

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search lore' }), 'smith')

    await vi.waitFor(() => expect(entryNames()).toEqual(['Borin']))
    expect(app.router.state.location.search).toBe('?q=smith')
  })

  it('finds entries by their text too, after the ones it names, showing where it matched', async () => {
    fakeApi([campaign(1, 'Zaonus')], [
      ...world(),
      entry(5, 1, 'Anvil Street', { type: 'location', body: 'Where every smith in town works.' }),
    ])
    renderRoute('/campaigns/1/lore')
    await screen.findByRole('link', { name: 'Borin' })

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search lore' }), 'smith')

    await vi.waitFor(() => expect(entryNames()).toEqual(['Borin', 'Anvil Street']))
    const street = screen.getByRole('link', { name: 'Anvil Street' }).closest('li')!
    expect(street).toHaveTextContent('Found in the text: Where every smith in town works.')
    expect(within(street).getByText('smith', { selector: 'mark' })).toBeInTheDocument()
    // Borin is found by his alias: his row keeps its first line, with nothing marked.
    const borin = screen.getByRole('link', { name: 'Borin' }).closest('li')!
    expect(borin).toHaveTextContent('A dwarf smith.')
    expect(borin.querySelector('mark')).toBeNull()
  })

  it('filters by type with the chips', async () => {
    fakeApi([campaign(1, 'Zaonus')], world())
    renderRoute('/campaigns/1/lore')
    await screen.findByRole('link', { name: 'Borin' })
    const chips = screen.getByRole('group', { name: 'Type' })

    await userEvent.click(within(chips).getByRole('button', { name: 'Location' }))

    await vi.waitFor(() => expect(entryNames()).toEqual(['Stonehold']))
    expect(within(chips).getByRole('button', { name: 'Location' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(chips).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('link', { name: 'New entry' })).toHaveAttribute(
      'href',
      '/campaigns/1/lore/new?type=location',
    )

    await userEvent.click(within(chips).getByRole('button', { name: 'All' }))
    await vi.waitFor(() => expect(entryNames()).toHaveLength(3))
  })

  it('filters by tag, listing tags with their counts', async () => {
    fakeApi([campaign(1, 'Zaonus')], world())
    renderRoute('/campaigns/1/lore')
    await screen.findByRole('link', { name: 'Borin' })
    const select = screen.getByRole('combobox', { name: 'Tag' })

    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'All tags',
      'dwarf (2)',
      'tavern (2)',
    ])
    await userEvent.selectOptions(select, 'tavern')

    await vi.waitFor(() => expect(entryNames()).toEqual(['Borin', 'Mira']))
  })

  it('keeps every change when filters change faster than the list re-renders', async () => {
    fakeApi([campaign(1, 'Zaonus')], world())
    const app = renderRoute('/campaigns/1/lore?type=location')
    await screen.findByRole('link', { name: 'Stonehold' })

    // Both before React Router has re-rendered with the first change.
    const all = screen.getByRole('button', { name: 'All' })
    const tag = screen.getByRole('combobox', { name: 'Tag' })
    act(() => {
      fireEvent.click(all)
      fireEvent.change(tag, { target: { value: 'tavern' } })
    })

    await vi.waitFor(() => expect(entryNames()).toEqual(['Borin', 'Mira']))
    expect(app.router.state.location.search).toBe('?tag=tavern')
  })

  it('opens with the filters from the URL', async () => {
    fakeApi([campaign(1, 'Zaonus')], world())
    renderRoute('/campaigns/1/lore?type=npc&tag=dwarf')

    await screen.findByRole('link', { name: 'Borin' })
    expect(entryNames()).toEqual(['Borin'])
  })

  it('says when nothing matches, and Clear filters shows everything again', async () => {
    fakeApi([campaign(1, 'Zaonus')], world())
    renderRoute('/campaigns/1/lore?q=nobody')

    expect(await screen.findByText('No entries match.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))

    await vi.waitFor(() => expect(entryNames()).toHaveLength(3))
    expect(screen.getByRole('searchbox', { name: 'Search lore' })).toHaveValue('')
  })

  it('explains what lore is for when the campaign has none', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/lore')

    expect(await screen.findByText(/Add the NPCs, places and factions of your world/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New entry' })).toHaveAttribute('href', '/campaigns/1/lore/new')
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
  })

  it('shows the server banner with Retry when the lore cannot load', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')], world())
    api.fail = (_, path) => path.startsWith('/api/campaigns/1/lore')
    renderRoute('/campaigns/1/lore')

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong: Boom.')

    api.fail = null
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('link', { name: 'Borin' })).toBeInTheDocument()
  })

  it('shows a loading message first', () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/lore')
    api.hold = new Promise(() => {})

    expect(screen.getByRole('status')).toBeInTheDocument()
  })
})
