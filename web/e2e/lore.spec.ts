// Lore entries: the list and its filters, an entry's page, and the editor.
import { createCampaign, expect, test, type Campaign, type Page } from './fixtures.ts'
import type { APIRequestContext } from '@playwright/test'

type Entry = { id: number; name: string }

async function createEntry(
  request: APIRequestContext,
  campaign: Campaign,
  data: Record<string, unknown>,
): Promise<Entry> {
  const response = await request.post(`/api/campaigns/${campaign.id}/lore`, { data })
  if (response.status() !== 201) throw new Error(`creating ${String(data.name)}: HTTP ${response.status()}`)
  return response.json()
}

const switcher = (page: Page, name: string) =>
  page.getByRole('button', { name: `Switch campaign, current: ${name}` })

test.describe('lore', () => {
  test('the Lore tab opens an empty list that says what lore is for', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)

    await page.getByRole('navigation', { name: 'Campaign sections' }).getByRole('link', { name: 'Lore' }).click()

    await expect(page).toHaveURL(`/campaigns/${campaign.id}/lore`)
    await expect(page.getByRole('heading', { name: 'Lore', exact: true })).toBeVisible()
    await expect(page.getByText(/Add the NPCs, places and factions of your world/)).toBeVisible()
    await page.getByRole('link', { name: 'New entry' }).click()
    await expect(page.getByRole('heading', { name: 'New lore entry' })).toBeVisible()
  })

  test('create, view, edit and delete an NPC', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/lore/new`)

    await page.getByRole('textbox', { name: 'Name' }).fill('Borin Ironhand')
    await expect(page.getByRole('combobox', { name: 'Type' })).toHaveValue('npc')
    await page.getByRole('checkbox', { name: 'DM only' }).check()
    const aliases = page.getByRole('textbox', { name: 'Aliases' })
    await aliases.fill('the Smith')
    await aliases.press('Enter')
    // Text still in the box when saving is kept too.
    await page.getByRole('combobox', { name: 'Tags' }).fill('dwarf')
    await page.getByRole('textbox', { name: 'Race value' }).fill('Dwarf')
    await page.getByRole('textbox', { name: 'Occupation value' }).fill('Blacksmith')
    await page.getByRole('textbox', { name: 'Notes' }).fill('Owes the party **a favor**.')
    await page.getByRole('button', { name: 'Preview' }).click()
    await expect(page.getByRole('region', { name: 'Notes preview' }).locator('strong')).toHaveText('a favor')
    await page.getByRole('button', { name: 'Create entry' }).click()

    await expect(page).toHaveURL(new RegExp(`/campaigns/${campaign.id}/lore/\\d+$`))
    await expect(page.getByRole('heading', { level: 2, name: 'Borin Ironhand' })).toBeVisible()
    await expect(page.getByText('DM only')).toBeVisible()
    await expect(page.getByText('Also known as the Smith')).toBeVisible()
    await expect(page.getByRole('list', { name: 'Tags' })).toContainText('dwarf')
    const fields = page.getByRole('table', { name: 'Fields' })
    await expect(fields).toContainText('Race')
    await expect(fields).toContainText('Blacksmith')
    // Untouched suggestions aren't saved.
    await expect(fields).not.toContainText('Voice')
    await expect(page.locator('strong', { hasText: 'a favor' })).toBeVisible()

    await page.getByRole('link', { name: 'Edit' }).click()
    await expect(page.getByRole('heading', { name: 'Edit Borin Ironhand' })).toBeVisible()
    await page.getByRole('textbox', { name: 'Name' }).fill('Borin Stonehand')
    await page.getByRole('button', { name: 'Remove alias the Smith' }).click()
    await page.getByRole('button', { name: 'Save' }).click()

    await expect(page.getByRole('heading', { level: 2, name: 'Borin Stonehand' })).toBeVisible()
    await expect(page.getByText(/Also known as/)).toHaveCount(0)

    await page.getByRole('button', { name: 'Delete' }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete entry' })
    await expect(dialog).toContainText(`Delete "Borin Stonehand"? This can't be undone.`)
    await dialog.getByRole('button', { name: 'Delete entry' }).click()

    await expect(page).toHaveURL(`/campaigns/${campaign.id}/lore`)
    await expect(page.getByText(/Add the NPCs, places and factions of your world/)).toBeVisible()
  })

  test('filter by type and tag, and search by alias', async ({ page, request, campaign }) => {
    await createEntry(request, campaign, { name: 'Borin', type: 'npc', aliases: ['the Smith'], tags: ['dwarf'] })
    await createEntry(request, campaign, { name: 'Mara', type: 'npc', tags: ['elf'] })
    await createEntry(request, campaign, { name: 'Highport', type: 'location', tags: ['dwarf'] })
    await page.goto(`/campaigns/${campaign.id}/lore`)

    const npcs = page.getByRole('region', { name: 'NPC' })
    const places = page.getByRole('region', { name: 'Location' })
    await expect(npcs.getByRole('link')).toHaveText(['Borin', 'Mara'])
    await expect(places.getByRole('link')).toHaveText(['Highport'])

    const types = page.getByRole('group', { name: 'Type' })
    await types.getByRole('button', { name: 'Location' }).click()
    await expect(page).toHaveURL(/type=location/)
    await expect(npcs).toHaveCount(0)
    await expect(places.getByRole('link')).toHaveText(['Highport'])
    await types.getByRole('button', { name: 'All' }).click()

    await page.getByRole('combobox', { name: 'Tag' }).selectOption('dwarf')
    await expect(npcs.getByRole('link')).toHaveText(['Borin'])
    await expect(places.getByRole('link')).toHaveText(['Highport'])

    // The filters are in the URL, so a reload keeps them.
    await page.reload()
    await expect(page.getByRole('combobox', { name: 'Tag' })).toHaveValue('dwarf')
    await expect(npcs.getByRole('link')).toHaveText(['Borin'])

    await page.getByRole('combobox', { name: 'Tag' }).selectOption('')
    await page.getByRole('searchbox', { name: 'Search lore' }).fill('smith')
    await expect(npcs.getByRole('link')).toHaveText(['Borin'])
    await expect(places).toHaveCount(0)

    await page.getByRole('searchbox', { name: 'Search lore' }).fill('nobody')
    await expect(page.getByText('No entries match.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filters' }).click()
    await expect(npcs.getByRole('link')).toHaveText(['Borin', 'Mara'])
    await expect(page.getByRole('searchbox', { name: 'Search lore' })).toHaveValue('')
  })

  test('leaving the editor with unsaved changes asks first', async ({ page, request, campaign }) => {
    const borin = await createEntry(request, campaign, { name: 'Borin', type: 'npc' })
    await page.goto(`/campaigns/${campaign.id}/lore/${borin.id}/edit`)

    await page.getByRole('textbox', { name: 'Notes' }).fill('Half-written thought')
    await page.getByRole('button', { name: 'Cancel' }).click()

    const dialog = page.getByRole('dialog', { name: 'Discard your changes?' })
    await dialog.getByRole('button', { name: 'Keep editing' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('textbox', { name: 'Notes' })).toHaveValue('Half-written thought')

    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('dialog', { name: 'Discard your changes?' }).getByRole('button', { name: 'Discard changes' }).click()

    await expect(page).toHaveURL(`/campaigns/${campaign.id}/lore/${borin.id}`)
    await expect(page.getByText('No notes yet.')).toBeVisible()
  })

  test("an entry from another campaign isn't found here", async ({ page, request, campaign, uniqueName }) => {
    const other = await createCampaign(request, uniqueName('Other'))
    const secret = await createEntry(request, other, { name: 'Secret', type: 'npc' })

    await page.goto(`/campaigns/${campaign.id}/lore/${secret.id}`)

    await expect(page.getByRole('heading', { name: 'Entry not found' })).toBeVisible()
    await expect(page.getByText('Secret')).toHaveCount(0)
    await page.getByRole('link', { name: 'Back to the lore' }).click()
    await expect(page).toHaveURL(`/campaigns/${campaign.id}/lore`)
  })

  test('switching campaigns stays on Lore, and a reload keeps the campaign', async ({ page, request, uniqueName }) => {
    const alpha = await createCampaign(request, uniqueName('Alpha'))
    const beta = await createCampaign(request, uniqueName('Beta'))
    await createEntry(request, beta, { name: 'Tidecaller', type: 'faction' })
    await page.goto(`/campaigns/${alpha.id}/lore`)

    await switcher(page, alpha.name).click()
    await page.getByRole('link', { name: beta.name }).click()

    await expect(page).toHaveURL(`/campaigns/${beta.id}/lore`)
    await expect(page.getByRole('region', { name: 'Faction' }).getByRole('link')).toHaveText(['Tidecaller'])

    await page.reload()
    await expect(switcher(page, beta.name)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Tidecaller' })).toBeVisible()
  })

  test('a list that fails to load shows a banner, and Retry recovers', async ({ page, campaign }) => {
    let failing = true
    await page.route(new RegExp(`/api/campaigns/${campaign.id}/lore(\\?.*)?$`), (route) =>
      failing ? route.fulfill({ status: 500, body: 'boom' }) : route.continue(),
    )
    await page.goto(`/campaigns/${campaign.id}/lore`)

    await expect(page.getByRole('alert')).toContainText('Something went wrong')
    failing = false
    await page.getByRole('button', { name: 'Retry' }).click()

    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByText(/Add the NPCs, places and factions of your world/)).toBeVisible()
  })

  test('an entry that no longer exists says so, with a way back', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/lore/999999`)

    await expect(page.getByRole('heading', { name: 'Entry not found' })).toBeVisible()
    await page.getByRole('link', { name: 'Back to the lore' }).click()
    await expect(page).toHaveURL(`/campaigns/${campaign.id}/lore`)
  })

  test('saving an entry deleted meanwhile is refused, and the edits stay', async ({ page, request, campaign }) => {
    const created = await request.post(`/api/campaigns/${campaign.id}/lore`, {
      data: { type: 'npc', name: 'Ysolde Venn', body: 'A harbor pilot.' },
    })
    const entry = (await created.json()) as { id: number }
    await page.goto(`/campaigns/${campaign.id}/lore/${entry.id}/edit`)
    const notes = page.getByRole('textbox', { name: 'Notes' })
    await notes.fill('A harbor pilot who knows the fog.')

    // Deleted on another device while this one edits.
    await request.delete(`/api/campaigns/${campaign.id}/lore/${entry.id}`)
    await page.getByRole('button', { name: 'Save', exact: true }).click()

    await expect(page.getByRole('alert')).toContainText(
      "This entry was deleted, so it can't be saved. Copy anything you need first.",
    )
    await expect(notes).toHaveValue('A harbor pilot who knows the fog.')
  })
})
