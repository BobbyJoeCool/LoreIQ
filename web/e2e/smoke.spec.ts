// Smoke tests: the app loads, the API answers on the same origin, and any app path serves the app.
import { expect, test } from '@playwright/test'

test.describe('smoke', () => {
  test('the app shell loads', async ({ page }) => {
    await page.goto('/')

    await expect(page).toHaveTitle('LoreIQ')
    await expect(page.getByRole('heading', { level: 1, name: 'LoreIQ' })).toBeVisible()
    await expect(page.getByRole('main')).toBeVisible()
  })

  test('the API answers on the same origin as the UI', async ({ request }) => {
    const response = await request.get('/api/health')

    expect(response.ok()).toBe(true)
    expect(await response.json()).toEqual({ status: 'ok', version: expect.any(String) })
  })

  test('any app path serves the app, so reloading a page works', async ({ page }) => {
    await page.goto('/campaigns/3')

    await expect(page.getByRole('heading', { level: 1, name: 'LoreIQ' })).toBeVisible()
  })

  test('an unknown API path is a 404, not the app', async ({ request }) => {
    const response = await request.get('/api/nope')

    expect(response.status()).toBe(404)
    expect(await response.json()).toEqual({ detail: 'Not Found' })
  })

  test('the API reports Ollama reachable and the models installed', async ({ request }) => {
    const response = await request.get('/api/status')

    expect(response.ok()).toBe(true)
    expect((await response.json()).ollama).toMatchObject({
      reachable: true,
      prep_model: 'fake-model',
      prep_model_installed: true,
      live_model: 'fake-model',
      live_model_installed: true,
      embed_model: 'fake-embed',
      embed_model_installed: true,
    })
  })

  test('the PWA manifest and its icons are served', async ({ page, request }) => {
    await page.goto('/')
    const href = await page.locator('link[rel="manifest"]').getAttribute('href')
    expect(href).toBe('/manifest.webmanifest')

    const manifest = await (await request.get(href!)).json()
    for (const icon of manifest.icons as { src: string }[]) {
      const response = await request.get(icon.src)
      expect(response.ok(), icon.src).toBe(true)
      expect(response.headers()['content-type']).toBe('image/png')
    }
  })
})
