// Runs against the stack whose Ollama refuses connections.
import { expect, test } from '@playwright/test'

test.describe('smoke with Ollama down', () => {
  test('the app shell still loads', async ({ page }) => {
    await page.goto('/')

    await expect(page.getByRole('heading', { level: 1, name: 'LoreIQ' })).toBeVisible()
  })

  test('the API still reports healthy, since health does not depend on Ollama', async ({
    request,
  }) => {
    const response = await request.get('/api/health')

    expect(response.ok()).toBe(true)
  })
})
