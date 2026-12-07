// Downloading a campaign as one file and importing it again (D157–D159), on the
// campaigns list; and the vault panel of an imported campaign that brought vault
// notes but has no vault folder.
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCampaign, expect, test, type Page } from './fixtures.ts'

const FIXTURE_VAULT = join(import.meta.dirname, '..', '..', 'tests', 'fixtures', 'vault')
const FIXTURE_NOTES = 30 // tests/fixtures/vault_expected.py: NOTES

const panel = (page: Page) => page.getByRole('region', { name: 'Obsidian vault' })

/** Download the campaign from the list; returns the saved file's path. */
async function download(page: Page, name: string): Promise<string> {
  await page.goto('/campaigns')
  const saved = page.waitForEvent('download')
  await page.getByRole('link', { name: `Download ${name}` }).click()
  const file = await saved
  expect(file.suggestedFilename()).toMatch(/^loreiq-[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.json$/)
  const path = join(await mkdtemp(join(tmpdir(), 'loreiq-export-')), file.suggestedFilename())
  await file.saveAs(path)
  return path
}

async function importFile(page: Page, path: string) {
  await page.goto('/campaigns')
  await page.getByLabel('Campaign file to import').setInputFiles(path)
}

test.describe('campaign export and import', () => {
  test('download a campaign, import the file, and open it', async ({ page, request, uniqueName }) => {
    const original = await createCampaign(request, uniqueName('Zaonus'), 'The drowned coast')
    const added = await request.post(`/api/campaigns/${original.id}/lore`, {
      data: { type: 'npc', name: 'Mara Vell', body: 'A fence on the docks.', tags: ['harbor'] },
    })
    expect(added.status()).toBe(201)

    const path = await download(page, original.name)
    // The original goes, so the import keeps its name.
    expect((await request.delete(`/api/campaigns/${original.id}`)).status()).toBe(204)
    await importFile(page, path)

    await expect(page.getByRole('status')).toHaveText(`Imported “${original.name}”.`)
    const item = page.getByRole('listitem').filter({ hasText: original.name })
    await expect(item).toContainText('The drowned coast')
    await expect(item).toContainText('1 lore entry')
    await item.getByRole('link', { name: original.name, exact: true }).click()
    await expect(page).toHaveURL(/\/campaigns\/\d+\/chat$/)
    await page.goto(page.url().replace(/\/chat$/, '/lore'))
    await expect(page.getByRole('link', { name: 'Mara Vell' })).toBeVisible()
  })

  test('a file that is not an export is refused with a reason', async ({ page }) => {
    const path = join(await mkdtemp(join(tmpdir(), 'loreiq-export-')), 'notes.json')
    await writeFile(path, '{"hello": "world"}')

    await importFile(page, path)

    await expect(page.getByRole('alert')).toHaveText(
      "Couldn't import notes.json: That file isn't a LoreIQ campaign export.",
    )
  })

  test('an imported campaign with vault notes offers to connect the vault or remove them', async ({
    page,
    request,
    uniqueName,
  }) => {
    const original = await createCampaign(request, uniqueName('Vellmark'))
    await page.goto(`/campaigns/${original.id}/lore`)
    await panel(page).getByRole('button', { name: 'Connect a vault' }).click()
    await page.getByRole('textbox', { name: 'Vault folder' }).fill(FIXTURE_VAULT)
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(panel(page).getByText(new RegExp(`^${FIXTURE_NOTES} notes · imported`))).toBeVisible({
      timeout: 15_000,
    })

    const path = await download(page, original.name)
    expect((await request.delete(`/api/campaigns/${original.id}`)).status()).toBe(204)
    await importFile(page, path)
    await expect(page.getByRole('status')).toHaveText(`Imported “${original.name}”.`)
    await page.getByRole('link', { name: original.name, exact: true }).click()
    await page.goto(page.url().replace(/\/chat$/, '/lore'))

    await expect(panel(page)).toContainText(
      `${FIXTURE_NOTES} notes came from an Obsidian vault in the imported file.`,
    )
    await panel(page).getByRole('button', { name: 'Remove them' }).click()
    const dialog = page.getByRole('dialog', { name: 'Remove the vault notes' })
    await dialog.getByRole('button', { name: 'Remove' }).click()

    await expect(dialog).toBeHidden()
    await expect(panel(page)).toContainText('Import your campaign notes')
    await expect(panel(page).getByRole('button', { name: 'Remove them' })).toBeHidden()
  })
})
