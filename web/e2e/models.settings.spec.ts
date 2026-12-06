// Per-mode models, on a stack of their own (see playwright.config.ts): its Live
// model is "fake-missing", which the fake Ollama doesn't have, and its Prep model
// is "fake-model". The fake answers "[fake:model]" with the model it was asked for.
import { expect, test, type Page } from './fixtures.ts'

const live = (page: Page) => page.getByRole('group', { name: 'Live' })
const prep = (page: Page) => page.getByRole('group', { name: 'Prep' })
const modelOf = (group: ReturnType<typeof live>) => group.getByRole('combobox', { name: 'Model' })
const MISSING =
  'The Live model "fake-missing" isn\'t installed. Pick another in Settings, or run `ollama pull fake-missing`.'

// The settings are app-wide and saved in this stack's database, which outlives a
// run: start each test from the defaults, one test at a time.
test.describe.configure({ mode: 'serial' })
test.beforeEach(async ({ request }) => {
  for (const mode of ['live', 'prep']) {
    const response = await request.put(`/api/model-settings/${mode}`, {
      data: { model: null, keep_alive: null },
    })
    expect(response.ok()).toBe(true)
  }
})

test('a missing Live model is reported on the Live screen, and fixed in Settings', async ({
  page,
  campaign,
}) => {
  await page.goto(`/campaigns/${campaign.id}/live`)
  await expect(page.getByRole('alert')).toContainText(MISSING)

  // Tapping anyway fails the same way, and saves no card.
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await page.getByRole('button', { name: '🧑 NPC' }).click()
  await expect(page.getByRole('alert')).toContainText(MISSING)
  await expect(page.getByRole('region', { name: 'Live feed' }).getByRole('article')).toHaveCount(0)

  await page.getByRole('link', { name: 'Open Settings' }).click()
  await expect(page).toHaveURL('/settings')
  await expect(modelOf(live(page))).toHaveText(/fake-missing \(not installed\)/)
  await expect(live(page).getByRole('alert')).toContainText('"fake-missing" isn\'t installed')

  await modelOf(live(page)).selectOption('fake-small:latest')
  await expect(live(page).getByText('Saved.')).toBeVisible()
  await expect(live(page).getByRole('alert')).toHaveCount(0)
})

test('each mode answers with its own model', async ({ page, campaign, request }) => {
  await request.put('/api/model-settings/live', { data: { model: 'fake-small' } })

  await page.goto(`/campaigns/${campaign.id}/live`)
  await page.getByRole('textbox', { name: /Context/ }).fill('[fake:model]')
  await page.getByRole('button', { name: '🧑 NPC' }).click()
  const card = page.getByRole('region', { name: 'Live feed' }).getByRole('article').first()
  await expect(card).toContainText('Model: fake-small')

  await page.getByRole('link', { name: 'Chat', exact: true }).click()
  await page.getByRole('textbox', { name: 'Message the Co-DM' }).fill('[fake:model]')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Model: fake-model')).toBeVisible()
})

test('changing the Live model in Settings changes the next tap', async ({ page, campaign }) => {
  await page.goto('/settings')
  await modelOf(live(page)).selectOption('fake-small:latest')
  await expect(live(page).getByText('Saved.')).toBeVisible()
  await expect(modelOf(prep(page))).toHaveValue('fake-model:latest')

  await page.goto(`/campaigns/${campaign.id}/live`)
  await page.getByRole('textbox', { name: /Context/ }).fill('[fake:model]')
  await page.getByRole('button', { name: '🧑 NPC' }).click()
  await expect(
    page.getByRole('region', { name: 'Live feed' }).getByRole('article').first(),
  ).toContainText('Model: fake-small')

  // A reload shows the saved choice, and a reset goes back to the default.
  await page.goto('/settings')
  await expect(modelOf(live(page))).toHaveValue('fake-small:latest')
  await live(page).getByRole('combobox', { name: 'Keep loaded after use' }).selectOption('1 hour')
  await expect(live(page).getByText('Saved.')).toBeVisible()
  await live(page).getByRole('button', { name: 'Reset to default' }).click()
  await expect(modelOf(live(page))).toHaveText(/fake-missing \(not installed\)/)
  await expect(live(page).getByRole('combobox', { name: 'Keep loaded after use' })).toHaveValue('30m')
})

test('the status reports each mode’s model, as picked', async ({ request }) => {
  await request.put('/api/model-settings/live', { data: { model: 'fake-small' } })
  const status = await (await request.get('/api/status')).json()
  expect(status.ollama).toMatchObject({
    prep_model: 'fake-model',
    prep_model_installed: true,
    live_model: 'fake-small',
    live_model_installed: true,
  })
})
