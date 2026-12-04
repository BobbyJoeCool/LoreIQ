// Runs against the stack whose Ollama refuses connections: a vault still imports,
// and its notes wait to be embedded.
import { join } from 'node:path'
import { expect, test } from './fixtures.ts'

const FIXTURE_VAULT = join(import.meta.dirname, '..', '..', 'tests', 'fixtures', 'vault')

test.describe('the Obsidian vault with Ollama down', () => {
  test('imports the notes and says embedding waits for Ollama', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/lore`)
    const panel = page.getByRole('region', { name: 'Obsidian vault' })
    await panel.getByRole('button', { name: 'Connect a vault' }).click()
    await page.getByRole('textbox', { name: 'Vault folder' }).fill(FIXTURE_VAULT)
    await page.getByRole('button', { name: 'Connect', exact: true }).click()

    await expect(panel.getByText(/^30 notes · imported/)).toBeVisible({ timeout: 15_000 })
    await expect(
      panel.getByText(
        /^Search: 0 of \d+ sections embedded\. Can't reach Ollama, so new notes can't be embedded yet\.$/,
      ),
    ).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('link', { name: 'Borin Ironhand' })).toBeVisible()
  })
})
