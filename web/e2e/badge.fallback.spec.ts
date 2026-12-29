// Who wrote each reply, on the stack with both a fake Ollama and a fake HailIQ. "[fake:hailiq-used-up]"
// in a message makes HailIQ refuse it, so Ollama steps in.
import { expect, test } from './fixtures.ts'

const NOTICE = "Ollama stepped in for HailIQ: None of HailIQ's models could answer."

// Both modes on HailIQ. The choice is saved in this stack's database, which outlives a run.
test.beforeEach(async ({ request }) => {
  for (const mode of ['live', 'prep']) {
    const response = await request.put(`/api/model-settings/${mode}`, {
      data: { provider: 'hailiq', alias: null, confirm_hailiq: true },
    })
    expect(response.ok()).toBe(true)
  }
})

test('chat replies say who answered and why Ollama stepped in, in History too', async ({
  page,
  campaign,
}) => {
  await page.goto(`/campaigns/${campaign.id}/chat`)
  const box = page.getByRole('textbox', { name: 'Message the Co-DM' })
  const replies = page.getByRole('article', { name: 'Co-DM' })
  /** Both replies, each with its own badge and only the second with the notice. */
  const showsBoth = async () => {
    await expect(replies).toHaveCount(2)
    await expect(replies.nth(0).getByText('HailIQ · groq', { exact: true })).toBeVisible()
    await expect(replies.nth(0).getByText(/stepped in/)).toHaveCount(0)
    await expect(replies.nth(1).getByText('Ollama', { exact: true })).toBeVisible()
    await expect(replies.nth(1).getByText(NOTICE)).toBeVisible()
  }

  await box.fill('a tavern')
  await box.press('Enter')
  await expect(replies.first()).toContainText('HailIQ smart, free, open: a tavern')
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
  await box.fill('a smith [fake:hailiq-used-up]')
  await box.press('Enter')
  await showsBoth()
  // Saved once Send is back: reload only then.
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)

  await page.reload()
  await showsBoth()

  await page.goto(`/campaigns/${campaign.id}/history`)
  await page.getByRole('main').getByRole('listitem').getByRole('link').first().click()
  await expect(page).toHaveURL(/\/history\/\d+$/)
  await showsBoth()
})

test('Live cards say who answered and why Ollama stepped in, after a reload too', async ({ page, campaign }) => {
  await page.goto(`/campaigns/${campaign.id}/live`)
  const cards = page.getByRole('region', { name: 'Live feed' }).getByRole('article')
  await page.getByRole('button', { name: '🧑 NPC' }).click()
  await expect(cards.first().getByText('HailIQ · groq', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '🍺 Tavern' })).toBeEnabled()

  await page.getByRole('textbox', { name: /Context/ }).fill('[fake:hailiq-used-up]')
  await page.getByRole('button', { name: '🍺 Tavern' }).click()
  /** Both cards, oldest first, each with its own badge and only the second with the notice. */
  const showsBoth = async () => {
    await expect(cards).toHaveCount(2)
    await expect(cards.nth(0).getByText('HailIQ · groq', { exact: true })).toBeVisible()
    await expect(cards.nth(0).getByText(/stepped in/)).toHaveCount(0)
    await expect(cards.nth(1).getByText('Ollama', { exact: true })).toBeVisible()
    await expect(cards.nth(1).getByText(NOTICE)).toBeVisible()
  }
  await showsBoth()
  // Only a finished card has Again, and only a finished card is saved: reload then.
  await expect(cards.nth(1).getByRole('button', { name: 'Again' })).toBeVisible()

  await page.reload()
  await showsBoth()
})
