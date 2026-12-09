// Runs against the stack whose Ollama refuses connections.
import { expect, test } from './fixtures.ts'

test('Settings says the models can’t be listed while Ollama is down, and Retry asks again', async ({ page }) => {
  await page.goto('/settings')

  const warning = page.getByRole('alert').filter({ hasText: "Can't reach Ollama" })
  await expect(warning).toContainText(
    "Can't reach Ollama, so the installed models can't be listed. Open the Ollama app (or run ollama serve), then press Retry.",
  )
  const [check] = await Promise.all([
    page.waitForRequest((request) => request.url().endsWith('/api/model-settings')),
    warning.getByRole('button', { name: 'Retry' }).click(),
  ])
  expect(check.method()).toBe('GET')
  await expect(warning).toBeVisible()
})
