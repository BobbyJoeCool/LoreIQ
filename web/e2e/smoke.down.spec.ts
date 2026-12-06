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

  test('the API reports Ollama unreachable, with a 200 response', async ({ request }) => {
    const response = await request.get('/api/status')

    expect(response.status()).toBe(200)
    expect((await response.json()).ollama).toMatchObject({
      reachable: false,
      prep_model_installed: false,
      live_model_installed: false,
      embed_model_installed: false,
    })
  })
})
