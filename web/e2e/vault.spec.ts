// The Obsidian vault on the Lore tab: connect the fixture vault (an invented
// world, tests/fixtures/vault), watch it import, read its read-only entries,
// re-scan, change and disconnect. Tests that change files work on a copy.
import { chmod, cp, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Campaign, type Page } from './fixtures.ts'

const FIXTURE_VAULT = join(import.meta.dirname, '..', '..', 'tests', 'fixtures', 'vault')
const FIXTURE_NOTES = 30 // tests/fixtures/vault_expected.py: NOTES

const panel = (page: Page) => page.getByRole('region', { name: 'Obsidian vault' })

async function copyOfVault(): Promise<string> {
  const folder = join(await mkdtemp(join(tmpdir(), 'loreiq-vault-')), 'Vellmark')
  await cp(FIXTURE_VAULT, folder, { recursive: true })
  return folder
}

async function connect(page: Page, campaign: Campaign, folder: string) {
  await page.goto(`/campaigns/${campaign.id}/lore`)
  await panel(page).getByRole('button', { name: 'Connect a vault' }).click()
  await page.getByRole('textbox', { name: 'Vault folder' }).fill(folder)
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
}

async function imported(page: Page, notes: number) {
  await expect(panel(page).getByText(new RegExp(`^${notes} notes · imported`))).toBeVisible({
    timeout: 15_000,
  })
}

test.describe('the Obsidian vault', () => {
  test('a path copied with shell escapes connects the vault', async ({ page, campaign }) => {
    // Finder's Copy as Pathname can escape spaces and tildes, as in an iCloud vault's path.
    const icloud = join(await mkdtemp(join(tmpdir(), 'loreiq-vault-')), 'Mobile Documents', 'iCloud~md~obsidian')
    const folder = join(icloud, 'Vellmark')
    await cp(FIXTURE_VAULT, folder, { recursive: true })

    await connect(page, campaign, folder.replace(/([ ~])/g, '\\$1'))

    await imported(page, FIXTURE_NOTES)
    await expect(panel(page).getByText('Vault: Vellmark')).toBeVisible()
  })

  test('connecting the vault imports its notes as lore, by type', async ({ page, campaign }) => {
    await connect(page, campaign, FIXTURE_VAULT)

    await imported(page, FIXTURE_NOTES)
    await expect(panel(page).getByText('Vault: vault')).toBeVisible()
    const npcs = page.getByRole('region', { name: 'NPC', exact: true })
    await expect(npcs.getByRole('link', { name: 'Borin Ironhand' })).toBeVisible()
    await expect(npcs.getByRole('link', { name: 'Captain Wenna' })).toBeVisible() // typed by its tag
    // The infobox isn't the preview.
    await expect(npcs.getByRole('listitem').filter({ hasText: 'Borin Ironhand' })).toContainText(
      'Who He Is',
    )
    await expect(
      page.getByRole('region', { name: 'Plot or quest' }).getByText('DM only'),
    ).toBeVisible()

    await panel(page).getByText('Import details').click()
    await expect(panel(page).getByRole('list', { name: 'Waiting for iCloud' })).toContainText(
      'Hollis Crane.md',
    )
    await expect(panel(page).getByRole('list', { name: 'Left out' })).toContainText('Templates/')
  })

  test('after importing, the notes are indexed for search', async ({ page, campaign }) => {
    await connect(page, campaign, FIXTURE_VAULT)
    await imported(page, FIXTURE_NOTES)

    // Embedding (by the fake Ollama's fake-embed) runs after the import; the panel polls.
    await expect(panel(page).getByText(/^Search ready: \d+ sections indexed\.$/)).toBeVisible({
      timeout: 15_000,
    })
  })

  test('searching finds notes by their text, showing where', async ({ page, campaign }) => {
    await connect(page, campaign, FIXTURE_VAULT)
    await imported(page, FIXTURE_NOTES)

    await page.getByRole('searchbox', { name: 'Search lore' }).fill('fog dock')

    const brinemoor = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Brinemoor' }) })
    await expect(brinemoor.first()).toContainText('Found in the text')
    await expect(brinemoor.first().locator('mark').first()).toHaveText(/fog/i)
    await expect(page.getByRole('link', { name: 'Borin Ironhand' })).toHaveCount(0)
  })

  test('a vault entry is read-only and opens in Obsidian', async ({ page, campaign }) => {
    await connect(page, campaign, FIXTURE_VAULT)
    await imported(page, FIXTURE_NOTES)

    await page.getByRole('link', { name: 'Borin Ironhand' }).click()

    await expect(page.getByRole('heading', { level: 2, name: 'Borin Ironhand' })).toBeVisible()
    await expect(page.getByText('People/NPCs/Northreach/Borin Ironhand.md')).toBeVisible()
    await expect(page.getByRole('table', { name: 'Fields' })).toContainText('Blacksmith')
    await expect(page.getByRole('link', { name: 'Open in Obsidian' })).toHaveAttribute(
      'href',
      'obsidian://open?path=' +
        encodeURIComponent(`${FIXTURE_VAULT}/People/NPCs/Northreach/Borin Ironhand.md`),
    )
    await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0)

    // The editor's address leads back to the entry.
    const url = page.url()
    await page.goto(`${url}/edit`)
    await expect(page).toHaveURL(url)
  })

  test('wikilinks lead from note to note, and back', async ({ page, campaign }) => {
    await connect(page, campaign, FIXTURE_VAULT)
    await imported(page, FIXTURE_NOTES)

    await page.getByRole('link', { name: 'Ysolde Venn' }).click()
    await page.getByRole('main').getByRole('link', { name: 'the smith' }).click()

    await expect(page.getByRole('heading', { level: 2, name: 'Borin Ironhand' })).toBeVisible()
    await expect(page.getByText('Called in your notes: the smith')).toBeVisible()
    const linkedFrom = page.getByRole('region', { name: 'Linked from' })
    await expect(linkedFrom.getByRole('link', { name: 'Old Tobble' })).toBeVisible()
    await linkedFrom.getByRole('link', { name: 'Old Tobble' }).click()

    await expect(page.getByRole('heading', { level: 2, name: 'Old Tobble' })).toBeVisible()
    // A link to a note nobody has written yet stays text.
    await expect(page.getByText(/The Drowned Bell/)).toBeVisible()
    await expect(page.getByRole('link', { name: 'The Drowned Bell' })).toHaveCount(0)
  })

  test('a hand-written entry with a vault note’s name is flagged', async ({ page, campaign, request }) => {
    await connect(page, campaign, FIXTURE_VAULT)
    await imported(page, FIXTURE_NOTES)
    await request.post(`/api/campaigns/${campaign.id}/lore`, {
      data: { type: 'npc', name: 'Borin Ironhand', body: 'My own notes.' },
    })

    await page.reload()

    const rows = page.getByRole('region', { name: 'NPC', exact: true }).getByRole('listitem')
    await expect(rows.filter({ hasText: 'My own notes.' })).toContainText('Also in the vault')
    const fromVault = rows.filter({ hasText: 'Borin Ironhand' }).filter({ hasNotText: 'My own notes.' })
    await expect(fromVault).toContainText('Who He Is')
    await expect(fromVault).not.toContainText('Also in the vault')
  })

  test('a folder that is not there is refused with the reason', async ({ page, campaign }) => {
    await connect(page, campaign, join(tmpdir(), 'loreiq-no-such-vault'))

    await expect(page.getByRole('alert')).toContainText("There's no folder at")
    await expect(page.getByRole('textbox', { name: 'Vault folder' })).toBeVisible()
  })

  test('a folder LoreIQ may not read is refused with how to allow it', async ({ page, campaign }) => {
    test.skip(process.getuid?.() === 0, 'root can read any folder')
    const folder = await copyOfVault()
    await chmod(folder, 0o000) // as macOS does to iCloud Drive for an app it hasn't allowed
    try {
      await connect(page, campaign, folder)

      const alert = page.getByRole('alert')
      await expect(alert).toContainText("LoreIQ isn't allowed to read")
      await expect(alert).toContainText('Privacy & Security')
    } finally {
      await chmod(folder, 0o755)
    }
  })

  test('re-scanning picks up a new note', async ({ page, campaign }) => {
    const folder = await copyOfVault()
    await connect(page, campaign, folder)
    await imported(page, FIXTURE_NOTES)
    await writeFile(join(folder, 'Locations', 'Gullhaven.md'), '---\ntags: town\n---\nA fishing town.\n')

    await panel(page).getByRole('button', { name: 'Re-scan' }).click()

    await imported(page, FIXTURE_NOTES + 1)
    await expect(page.getByRole('link', { name: 'Gullhaven' })).toBeVisible()
  })

  test('changing to another folder replaces the entries, after a confirmation', async ({ page, campaign }) => {
    const other = await mkdtemp(join(tmpdir(), 'loreiq-other-'))
    await writeFile(join(other, 'Only Note.md'), 'The only note.\n')
    await connect(page, campaign, FIXTURE_VAULT)
    await imported(page, FIXTURE_NOTES)

    await panel(page).getByRole('button', { name: 'Change' }).click()
    await page.getByRole('textbox', { name: 'Vault folder' }).fill(other)
    await page.getByRole('button', { name: 'Save' }).click()
    const dialog = page.getByRole('dialog', { name: 'Change the vault' })
    await expect(dialog).toContainText(`The ${FIXTURE_NOTES} entries imported from vault will be removed`)
    await dialog.getByRole('button', { name: 'Change vault' }).click()

    await expect(panel(page).getByText(/^1 note · imported/)).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('link', { name: 'Only Note' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Borin Ironhand' })).toHaveCount(0)
  })

  test('disconnecting removes the vault entries and keeps hand-written ones', async ({ page, campaign, request }) => {
    await request.post(`/api/campaigns/${campaign.id}/lore`, { data: { type: 'npc', name: 'Mara' } })
    await connect(page, campaign, FIXTURE_VAULT)
    await imported(page, FIXTURE_NOTES)

    await panel(page).getByRole('button', { name: 'Disconnect' }).click()
    const dialog = page.getByRole('dialog', { name: 'Disconnect the vault' })
    await expect(dialog).toContainText(`The ${FIXTURE_NOTES} entries imported from it will be removed`)
    await dialog.getByRole('button', { name: 'Disconnect' }).click()

    await expect(panel(page).getByRole('button', { name: 'Connect a vault' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Mara' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Borin Ironhand' })).toHaveCount(0)
  })
})
