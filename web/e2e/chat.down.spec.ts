// Runs against the stack whose Ollama refuses connections.
import { expect, test } from './fixtures.ts'

const ollamaDown =
  "Can't reach Ollama. Open the Ollama app (or run ollama serve), then press Retry."

test.describe('chat with Ollama down', () => {
  test('the banner says Ollama is unreachable as soon as the page loads', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)

    // Start Ollama joins Retry only where Ollama is installed, so it isn't checked here.
    await expect(page.getByRole('alert')).toContainText(ollamaDown)
    await expect(page.getByRole('alert').getByRole('button', { name: 'Retry' })).toBeVisible()
    await expect(page.getByRole('alert').locator('code')).toHaveText('ollama serve')
  })

  test('sending gives the message back so it can be retried', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    const box = page.getByRole('textbox', { name: 'Message the Co-DM' })

    await box.fill('a tavern')
    await box.press('Enter')

    await expect(page.getByRole('alert')).toContainText("Can't reach Ollama.")
    await expect(box).toHaveValue('a tavern')
    await expect(page.getByRole('article')).toHaveCount(0)
  })

  test('a quick button gives its context back so it can be retried', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    const box = page.getByRole('textbox', { name: 'Message the Co-DM' })
    await box.fill('a dwarf smith')

    await page.getByRole('group', { name: 'Quick buttons' }).getByRole('button', { name: '🧑 NPC' }).click()

    await expect(page.getByRole('alert')).toContainText("Can't reach Ollama.")
    await expect(box).toHaveValue('a dwarf smith')
    await expect(page.getByRole('article')).toHaveCount(0)
    await expect(page.getByRole('group', { name: 'Quick buttons' })).toBeVisible()
  })

  test('a Prep action gives the draft back so it can be retried', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    const box = page.getByRole('textbox', { name: 'Message the Co-DM' })
    await box.fill('They burned the warehouse')

    await page.getByRole('group', { name: 'Prep actions' }).getByRole('button', { name: '🎲 Consequences' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Start' }).click()

    await expect(page.getByRole('alert')).toContainText("Can't reach Ollama.")
    await expect(box).toHaveValue('They burned the warehouse')
    await expect(page.getByRole('article')).toHaveCount(0)
  })

  test('Retry checks again', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await expect(page.getByRole('alert')).toContainText("Can't reach Ollama.")

    const [check] = await Promise.all([
      page.waitForRequest((request) => request.url().endsWith('/api/status')),
      page.getByRole('button', { name: 'Retry' }).click(),
    ])

    expect(check.method()).toBe('GET')
    await expect(page.getByRole('alert')).toContainText("Can't reach Ollama.")
  })
})
