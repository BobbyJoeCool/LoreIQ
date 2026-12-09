// Unit tests for the New and Edit entry pages and their form.
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { campaign, entry, fakeApi } from '../test/fakeApi'
import { renderRoute } from '../test/renderRoute'

afterEach(() => {
  vi.unstubAllGlobals()
})

const name = () => screen.getByRole('textbox', { name: 'Name' })
const save = (label = 'Create entry') => screen.getByRole('button', { name: label })
const fieldNames = () =>
  screen.getAllByRole('combobox', { name: /^Field \d+ name$/ }).map((input) => (input as HTMLInputElement).value)

async function openNew(path = '/campaigns/1/lore/new', lore = [entry(9, 1, 'Mira', { tags: ['tavern', 'dwarf'] })]) {
  const api = fakeApi([campaign(1, 'Zaonus')], lore)
  const app = renderRoute(path)
  await screen.findByRole('heading', { name: 'New lore entry' })
  return { api, app }
}

const posted = (api: ReturnType<typeof fakeApi>) =>
  api.calls.find((call) => call.method === 'POST' && call.path === '/api/campaigns/1/lore')?.body

describe('a new lore entry', () => {
  it('starts as an NPC with its suggested fields as empty rows', async () => {
    await openNew()

    expect(screen.getByRole('combobox', { name: 'Type' })).toHaveValue('npc')
    expect(fieldNames()).toEqual(['Race', 'Occupation'])
  })

  it('starts with the type from the list filter', async () => {
    await openNew('/campaigns/1/lore/new?type=location')

    expect(screen.getByRole('combobox', { name: 'Type' })).toHaveValue('location')
    expect(fieldNames()).toEqual(['Region'])
  })

  it('needs a name before it can be saved', async () => {
    await openNew()

    expect(save()).toBeDisabled()
    await userEvent.type(name(), '   ')
    expect(save()).toBeDisabled()
    await userEvent.type(name(), 'Borin')
    expect(save()).toBeEnabled()
  })

  it('saves everything, dropping empty field rows, then shows the entry', async () => {
    const { api, app } = await openNew()

    await userEvent.type(name(), 'Borin')
    await userEvent.click(screen.getByRole('checkbox', { name: 'DM only' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Aliases' }), 'the Smith{Enter}Bo{Enter}')
    await userEvent.type(screen.getByRole('combobox', { name: 'Tags' }), 'dwarf{Enter}')
    await userEvent.type(screen.getByRole('textbox', { name: 'Race value' }), 'Dwarf')
    await userEvent.type(screen.getByRole('textbox', { name: 'Notes' }), 'A smith.')
    await userEvent.click(save())

    await screen.findByRole('heading', { level: 2, name: 'Borin' })
    expect(posted(api)).toEqual({
      type: 'npc',
      name: 'Borin',
      body: 'A smith.',
      aliases: ['the Smith', 'Bo'],
      tags: ['dwarf'],
      fields: [{ key: 'Race', value: 'Dwarf' }],
      dm_only: true,
    })
    expect(app.path()).toBe('/campaigns/1/lore/10')
  })

  it('replaces the history entry, so Back from the saved entry returns to the list', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    const app = renderRoute('/campaigns/1/lore')
    await userEvent.click(await screen.findByRole('link', { name: 'New entry' }))
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Borin')
    await userEvent.click(save())
    await screen.findByRole('heading', { level: 2, name: 'Borin' })

    await act(() => app.router.navigate(-1))

    expect(app.path()).toBe('/campaigns/1/lore')
  })

  it('adds alias text that was typed but not entered', async () => {
    const { api } = await openNew()

    await userEvent.type(name(), 'Borin')
    await userEvent.type(screen.getByRole('textbox', { name: 'Aliases' }), 'Bo')
    await userEvent.type(screen.getByRole('combobox', { name: 'Tags' }), 'smith')
    await userEvent.click(save())

    await screen.findByRole('heading', { level: 2, name: 'Borin' })
    expect(posted(api)).toMatchObject({ aliases: ['Bo'], tags: ['smith'] })
  })

  it('shows aliases as chips that can be removed, and ignores repeats', async () => {
    await openNew()
    const aliases = screen.getByRole('textbox', { name: 'Aliases' })

    await userEvent.type(aliases, 'Bo{Enter}bo{Enter}Smith{Enter}')
    const chips = screen.getByRole('list', { name: 'Aliases' })
    expect(within(chips).getAllByRole('listitem').map((chip) => chip.firstChild?.textContent)).toEqual([
      'Bo',
      'Smith',
    ])

    await userEvent.click(screen.getByRole('button', { name: 'Remove alias Bo' }))
    expect(within(chips).getAllByRole('listitem')).toHaveLength(1)
  })

  it("suggests the campaign's tags that the entry doesn't have yet", async () => {
    await openNew()
    const tags = screen.getByRole('combobox', { name: 'Tags' })
    const options = () =>
      Array.from(document.getElementById(tags.getAttribute('list')!)!.querySelectorAll('option')).map(
        (option) => option.value,
      )

    await vi.waitFor(() => expect(options()).toEqual(['dwarf', 'tavern']))
    await userEvent.type(tags, 'Tavern{Enter}')
    expect(options()).toEqual(['dwarf'])
  })

  it('adds, reorders and removes field rows', async () => {
    const { api } = await openNew()
    await userEvent.type(name(), 'Borin')

    await userEvent.click(screen.getByRole('button', { name: 'Add field' }))
    await userEvent.type(screen.getByRole('combobox', { name: 'Field 3 name' }), 'Voice')
    await userEvent.type(screen.getByRole('textbox', { name: 'Voice value' }), 'Gravelly')
    await userEvent.type(screen.getByRole('textbox', { name: 'Race value' }), 'Dwarf')
    await userEvent.click(screen.getByRole('button', { name: 'Move Voice up' }))
    await userEvent.click(screen.getByRole('button', { name: 'Move Voice up' }))
    expect(fieldNames()).toEqual(['Voice', 'Race', 'Occupation'])
    expect(screen.getByRole('button', { name: 'Move Voice up' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Occupation' }))
    expect(fieldNames()).toEqual(['Voice', 'Race'])

    await userEvent.click(save())
    await screen.findByRole('heading', { level: 2, name: 'Borin' })
    expect(posted(api)).toMatchObject({
      fields: [
        { key: 'Voice', value: 'Gravelly' },
        { key: 'Race', value: 'Dwarf' },
      ],
    })
  })

  it("suggests the type's field names that aren't used yet", async () => {
    await openNew()
    const key = screen.getAllByRole('combobox', { name: /^Field \d+ name$/ })[0]
    const options = () =>
      Array.from(document.getElementById(key.getAttribute('list')!)!.querySelectorAll('option')).map(
        (option) => option.value,
      )

    expect(options()).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Remove Race' }))
    expect(options()).toEqual(['Race'])
  })

  it('changing the type swaps untouched suggestions and keeps filled fields', async () => {
    await openNew()
    await userEvent.type(screen.getByRole('textbox', { name: 'Race value' }), 'Dwarf')

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'location')

    expect(fieldNames()).toEqual(['Race', 'Region'])
  })

  it('shows field errors under the field and does not save', async () => {
    const { api } = await openNew()
    await userEvent.type(name(), 'Borin')
    await userEvent.clear(screen.getByRole('combobox', { name: 'Field 2 name' }))
    await userEvent.type(screen.getByRole('combobox', { name: 'Field 2 name' }), 'race')
    await userEvent.type(screen.getByRole('textbox', { name: 'Race value' }), 'Dwarf')
    await userEvent.type(screen.getByRole('textbox', { name: 'race value' }), 'Elf')

    await userEvent.click(save())

    expect(screen.getByRole('combobox', { name: 'Field 2 name' })).toHaveAccessibleDescription(
      'Another field is already called "race".',
    )
    expect(posted(api)).toBeUndefined()
  })

  it('Write | Preview shows the notes rendered as Markdown', async () => {
    await openNew()
    await userEvent.type(screen.getByRole('textbox', { name: 'Notes' }), '**Bold** move')

    await userEvent.click(screen.getByRole('button', { name: 'Preview' }))
    const preview = screen.getByRole('region', { name: 'Notes preview' })
    expect(within(preview).getByText('Bold').tagName).toBe('STRONG')
    expect(screen.getByRole('button', { name: 'Preview' })).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(screen.getByRole('button', { name: 'Write' }))
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('**Bold** move')
  })

  it('explains an unreachable server and keeps what was typed', async () => {
    const { api } = await openNew()
    await userEvent.type(name(), 'Borin')

    api.down = true
    await userEvent.click(save())

    expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach the LoreIQ server.")
    expect(name()).toHaveValue('Borin')
  })
})

describe('a failed background refresh', () => {
  it('leaves a new entry\'s draft alone', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')])
    const app = renderRoute('/campaigns/1/lore/new')
    await screen.findByRole('heading', { name: 'New lore entry' })
    await userEvent.type(name(), 'Borin')

    api.down = true
    await act(async () => {
      await app.queryClient.refetchQueries()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(name()).toHaveValue('Borin')
  })
})

describe('leaving with unsaved changes', () => {
  it('asks first, and Keep editing stays', async () => {
    const { app } = await openNew()
    await userEvent.type(name(), 'Borin')

    await userEvent.click(screen.getByRole('link', { name: 'Chat' }))

    const dialog = screen.getByRole('dialog', { name: 'Discard your changes?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }))
    expect(app.path()).toBe('/campaigns/1/lore/new')
    expect(name()).toHaveValue('Borin')
  })

  it('Discard changes leaves', async () => {
    const { app } = await openNew()
    await userEvent.type(name(), 'Borin')

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }))

    expect(app.path()).toBe('/campaigns/1/lore')
  })

  it('does not ask when nothing changed', async () => {
    const { app } = await openNew()

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(app.path()).toBe('/campaigns/1/lore')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('asks the browser to confirm closing or reloading the tab', async () => {
    await openNew()
    await userEvent.type(name(), 'B')

    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
  })
})

describe('editing a lore entry', () => {
  const borin = () =>
    entry(7, 1, 'Borin', {
      aliases: ['Bo'],
      tags: ['dwarf'],
      fields: [{ key: 'Race', value: 'Dwarf' }],
      body: 'Old notes.',
    })

  it('starts from the entry, without adding suggestion rows', async () => {
    fakeApi([campaign(1, 'Zaonus')], [borin()])
    renderRoute('/campaigns/1/lore/7/edit')

    expect(await screen.findByRole('heading', { name: 'Edit Borin' })).toBeInTheDocument()
    expect(name()).toHaveValue('Borin')
    expect(fieldNames()).toEqual(['Race'])
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('Old notes.')
  })

  it('saves the changes and shows the entry, without asking to discard', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')], [borin()])
    const app = renderRoute('/campaigns/1/lore/7/edit')
    await screen.findByRole('heading', { name: 'Edit Borin' })

    await userEvent.clear(name())
    await userEvent.type(name(), 'Borin the Bold')
    await userEvent.click(save('Save'))

    expect(await screen.findByRole('heading', { level: 2, name: 'Borin the Bold' })).toBeInTheDocument()
    expect(app.path()).toBe('/campaigns/1/lore/7')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({
      name: 'Borin the Bold',
      aliases: ['Bo'],
      fields: [{ key: 'Race', value: 'Dwarf' }],
    })
  })

  it('keeps the draft when a background refresh fails', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')], [borin()])
    const app = renderRoute('/campaigns/1/lore/7/edit')
    await screen.findByRole('heading', { name: 'Edit Borin' })
    await userEvent.type(screen.getByRole('textbox', { name: 'Notes' }), ' New thought.')

    api.down = true
    await act(async () => {
      await app.queryClient.refetchQueries()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('Old notes. New thought.')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('keeps the draft when a refresh finds the entry deleted elsewhere', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')], [borin()])
    const app = renderRoute('/campaigns/1/lore/7/edit')
    await screen.findByRole('heading', { name: 'Edit Borin' })
    await userEvent.type(screen.getByRole('textbox', { name: 'Notes' }), ' New thought.')

    api.lore = []
    await act(async () => {
      await app.queryClient.refetchQueries()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(screen.queryByRole('heading', { name: 'Entry not found' })).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('Old notes. New thought.')
  })

  it('locks the form while saving, so nothing typed then is lost', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')], [borin()])
    renderRoute('/campaigns/1/lore/7/edit')
    await screen.findByRole('heading', { name: 'Edit Borin' })
    let release = () => {}
    api.hold = new Promise((resolve) => (release = resolve))

    await userEvent.click(save('Save'))

    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'Notes' })).toBeDisabled()
    expect(name()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add field' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await act(async () => release())
    expect(await screen.findByRole('heading', { level: 2, name: 'Borin' })).toBeInTheDocument()
  })

  it('unlocks the form when saving fails', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')], [borin()])
    renderRoute('/campaigns/1/lore/7/edit')
    await screen.findByRole('heading', { name: 'Edit Borin' })
    api.down = true

    await userEvent.click(save('Save'))

    expect(await screen.findByText(/Can't reach the LoreIQ server/)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Notes' })).toBeEnabled()
  })

  it('says so when the entry was deleted while being edited', async () => {
    const api = fakeApi([campaign(1, 'Zaonus')], [borin()])
    renderRoute('/campaigns/1/lore/7/edit')
    await screen.findByRole('heading', { name: 'Edit Borin' })

    api.lore = []
    await userEvent.type(name(), '!')
    await userEvent.click(save('Save'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "This entry was deleted, so it can't be saved.",
    )
  })

  it('says "Entry not found" for a missing entry', async () => {
    fakeApi([campaign(1, 'Zaonus')])
    renderRoute('/campaigns/1/lore/7/edit')

    expect(await screen.findByRole('heading', { name: 'Entry not found' })).toBeInTheDocument()
  })
})
