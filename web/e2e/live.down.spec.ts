// Runs against the stack whose Ollama refuses connections.
import { expect, test } from './fixtures.ts'

test('a quick button says Ollama is unreachable and saves no card', async ({ page, campaign }) => {
  await page.goto(`/campaigns/${campaign.id}/live`)
  await page.getByRole('button', { name: '🧑 NPC' }).click()

  await expect(page.getByRole('alert')).toContainText("Can't reach Ollama.")
  await expect(page.getByRole('region', { name: 'Live feed' }).getByRole('article')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '🧑 NPC' })).toBeEnabled()
})
