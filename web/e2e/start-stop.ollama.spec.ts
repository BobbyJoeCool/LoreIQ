// Runs against the stack that starts and stops a fake Ollama itself (step 6.5):
// nothing listens on its Ollama port until Start runs `ollama serve`. One Ollama
// for the whole stack, so these tests run one at a time and leave it stopped.
import { spawn } from 'node:child_process'
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from './fixtures.ts'

test.describe.configure({ mode: 'serial' })

async function stopOllama(request: APIRequestContext) {
  const response = await request.post('/api/ollama/stop')
  // 409: nothing LoreIQ started is running, which is the state wanted.
  expect([200, 409]).toContain(response.status())
}

test.beforeEach(async ({ request }) => stopOllama(request))
test.afterEach(async ({ request }) => stopOllama(request))

test('Settings starts Ollama as LoreIQ’s own, and stops it', async ({ page }) => {
  await page.goto('/settings')
  const ollama = page.getByRole('region', { name: 'Ollama' })

  await expect(ollama.getByText('Stopped.')).toBeVisible()
  await ollama.getByRole('button', { name: 'Start Ollama' }).click()
  await expect(ollama.getByText(/LoreIQ started it/)).toBeVisible()

  await ollama.getByRole('button', { name: 'Stop Ollama' }).click()
  await expect(ollama.getByText('Stopped.')).toBeVisible()
  await expect(ollama.getByRole('button', { name: 'Start Ollama' })).toBeVisible()
})

test('the chat’s banner starts Ollama, then clears', async ({ page, campaign }) => {
  await page.goto(`/campaigns/${campaign.id}/chat`)
  const banner = page.getByRole('alert').filter({ hasText: "Can't reach Ollama" })

  await expect(banner).toBeVisible()
  await banner.getByRole('button', { name: 'Start Ollama' }).click()

  await expect(page.getByText(/Can't reach Ollama/)).toHaveCount(0)
})

test('a Live tap that finds Ollama down offers to start it', async ({ page, campaign }) => {
  await page.goto(`/campaigns/${campaign.id}/live`)
  await page.getByRole('button', { name: '🧑 NPC' }).click()
  const problem = page.getByRole('alert').filter({ hasText: "Can't reach Ollama" })

  await expect(problem).toBeVisible()
  await problem.getByRole('button', { name: 'Start Ollama' }).click()

  await expect(page.getByText(/Can't reach Ollama/)).toHaveCount(0)
})

test('an Ollama started outside LoreIQ shows as such, with no Stop', async ({ page, request }) => {
  // As if started in a terminal: the same fake, on the stack's Ollama port.
  const outside = spawn('uv', ['run', 'python', '../tests/fake_ollama_serve.py', 'serve'], {
    env: { ...process.env, OLLAMA_HOST: '127.0.0.1:11437' },
    stdio: 'ignore',
  })
  try {
    await expect
      .poll(async () => (await (await request.get('/api/ollama')).json()).state, { timeout: 15_000 })
      .toBe('running')

    await page.goto('/settings')
    const ollama = page.getByRole('region', { name: 'Ollama' })
    await expect(ollama.getByText(/Running outside LoreIQ/)).toBeVisible()
    await expect(ollama.getByRole('button', { name: 'Stop Ollama' })).toHaveCount(0)
    const refused = await request.post('/api/ollama/stop')
    expect(refused.status()).toBe(409)
    expect((await refused.json()).detail.code).toBe('ollama_not_managed')
  } finally {
    outside.kill()
    await expect
      .poll(async () => (await (await request.get('/api/ollama')).json()).state, { timeout: 15_000 })
      .toBe('stopped')
  }
})
