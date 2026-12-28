// HailIQ on the Settings screen, on the stack with a fake HailIQ and no Ollama. The fake
// answers with the alias, paid replies and privacy choice it was sent.
import { expect, test } from './fixtures.ts'

// The choices are app-wide and saved in this stack's database, which outlives a run: start as if
// HailIQ had never been turned on.
test.beforeEach(async ({ request }) => {
  const reset = { confirmed: null, paid_replies: null, privacy: null }
  expect((await request.put('/api/hailiq-settings', { data: reset })).ok()).toBe(true)
  for (const mode of ['live', 'prep']) {
    const response = await request.put(`/api/model-settings/${mode}`, {
      data: { provider: null, alias: null },
    })
    expect(response.ok()).toBe(true)
  }
})

test('turning HailIQ on for Live asks once, and Live’s next tap uses every choice', async ({
  page,
  campaign,
}) => {
  await page.goto('/settings')
  const live = page.getByRole('group', { name: 'Live', exact: true })
  const prep = page.getByRole('group', { name: 'Prep', exact: true })
  const hailiq = page.getByRole('region', { name: 'HailIQ' })
  const answeredBy = live.getByRole('combobox', { name: 'Answered by' })
  await expect(hailiq.getByText('Set up, and answering.')).toBeVisible()

  // Cancelling changes nothing, even after a reload.
  await answeredBy.selectOption('hailiq')
  const dialog = page.getByRole('dialog', { name: 'Send notes to HailIQ?' })
  await expect(dialog).toContainText('That includes DM-only notes.')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.reload()
  await expect(answeredBy).toHaveValue('ollama')

  await answeredBy.selectOption('hailiq')
  await dialog.getByRole('button', { name: 'Turn on HailIQ' }).click()
  await expect(dialog).toHaveCount(0)
  await live.getByRole('combobox', { name: 'HailIQ alias' }).selectOption('smart')
  await expect(live.getByText('Saved.')).toBeVisible()
  await hailiq.getByRole('combobox', { name: 'Paid replies' }).selectOption('Paid')
  await expect(hailiq.getByText('every reply can cost money')).toBeVisible()
  await hailiq.getByRole('combobox', { name: 'Who may answer' }).selectOption('no-train')
  await expect(hailiq.getByText("whose terms say they don't train")).toBeVisible()

  await page.reload()
  await expect(answeredBy).toHaveValue('hailiq')
  await expect(live.getByRole('combobox', { name: 'HailIQ alias' })).toHaveValue('smart')
  await expect(hailiq.getByRole('combobox', { name: 'Paid replies' })).toHaveValue('paid')
  await expect(hailiq.getByRole('combobox', { name: 'Who may answer' })).toHaveValue('no-train')

  // Confirmed for both modes: Prep switches without asking.
  await prep.getByRole('combobox', { name: 'Answered by' }).selectOption('hailiq')
  await expect(prep.getByRole('combobox', { name: 'HailIQ alias' })).toHaveValue('smart')
  await expect(dialog).toHaveCount(0)

  await page.goto(`/campaigns/${campaign.id}/live`)
  await page.getByRole('button', { name: '🧑 NPC' }).click()
  await expect(
    page.getByRole('region', { name: 'Live feed' }).getByRole('article').first(),
  ).toContainText('HailIQ smart, paid, no-train:')
})

test('while HailIQ is down Settings warns and a mode can still use it, and Retry recovers', async ({
  page,
  request,
}) => {
  // The fake HailIQ itself (see playwright.config.ts), so LoreIQ's own check sees the outage.
  const setDown = (down: boolean) => request.put(`http://127.0.0.1:8181/fake/down?down=${down}`)
  expect((await setDown(true)).ok()).toBe(true)
  try {
    await page.goto('/settings')
    const hailiq = page.getByRole('region', { name: 'HailIQ' })
    await expect(hailiq.getByRole('alert')).toContainText(
      "HailIQ returned HTTP 502. Until that's fixed, Ollama answers for any mode set to HailIQ.",
    )
    const live = page.getByRole('group', { name: 'Live', exact: true })
    await live.getByRole('combobox', { name: 'Answered by' }).selectOption('hailiq')
    await page.getByRole('button', { name: 'Turn on HailIQ' }).click()
    const alias = live.getByRole('combobox', { name: 'HailIQ alias' })
    await expect(alias).toHaveValue('fast')
    await expect(alias).toBeDisabled()

    await setDown(false)
    await hailiq.getByRole('button', { name: 'Retry' }).click()
    await expect(hailiq.getByText('Set up, and answering.')).toBeVisible()
    await expect(alias).toBeEnabled()
  } finally {
    await setDown(false) // the next test, and the next run, need it up
  }
})
