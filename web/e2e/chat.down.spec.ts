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

  test('Send, the quick buttons and the Prep actions wait, and the typing is kept (#99)', async ({
    page,
    campaign,
  }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await expect(page.getByRole('alert')).toContainText("Can't reach Ollama.")
    const box = page.getByRole('textbox', { name: 'Message the Co-DM' })

    await box.fill('a tavern')
    await box.press('Enter')

    await expect(box).toHaveValue('a tavern')
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
    await expect(page.getByText('Sending waits until Ollama is running.')).toBeVisible()
    await expect(
      page.getByRole('group', { name: 'Quick buttons' }).getByRole('button', { name: '🧑 NPC' }),
    ).toBeDisabled()
    await expect(
      page.getByRole('group', { name: 'Prep actions' }).getByRole('button', { name: '🎲 Consequences' }),
    ).toBeDisabled()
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
