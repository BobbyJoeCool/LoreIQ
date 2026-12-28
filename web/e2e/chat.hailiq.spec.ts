// Runs against the stack with a fake HailIQ and no Ollama.
import { expect, test } from './fixtures.ts'

test.describe('chat with Prep on HailIQ and Ollama down', () => {
  test.beforeEach(async ({ request }) => {
    // The other file on this stack changes these too, and they outlive a run.
    const choices = await request.put('/api/hailiq-settings', {
      data: { paid_replies: null, privacy: null },
    })
    expect(choices.status()).toBe(200)
    const response = await request.put('/api/model-settings/prep', {
      data: { provider: 'hailiq', alias: null, confirm_hailiq: true },
    })
    expect(response.status()).toBe(200)
  })

  test('nothing waits for Ollama, and HailIQ answers', async ({ page, campaign }) => {
    const status = page.waitForResponse((response) => response.url().endsWith('/api/status'))
    await page.goto(`/campaigns/${campaign.id}/chat`)
    // The status has said Ollama is down, so a held Send would show by now.
    expect((await (await status).json()).ollama.reachable).toBe(false)
    await expect(
      page.getByRole('group', { name: 'Quick buttons' }).getByRole('button', { name: '🧑 NPC' }),
    ).toBeEnabled()

    const box = page.getByRole('textbox', { name: 'Message the Co-DM' })
    await box.fill('a tavern')
    await box.press('Enter')

    await expect(page.getByRole('article', { name: 'Co-DM' })).toContainText(
      'HailIQ smart, free, open: a tavern',
    )
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('when HailIQ fails too, the banner gives both reasons and Send still works', async ({
    page,
    campaign,
  }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    const box = page.getByRole('textbox', { name: 'Message the Co-DM' })
    await box.fill('a tavern [fake:hailiq-used-up]')
    await box.press('Enter')

    await expect(page.getByRole('alert')).toContainText(
      "None of HailIQ's models could answer. Ollama couldn't answer either: Can't reach Ollama",
    )
    await box.fill('a tavern')
    await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()
  })
})
