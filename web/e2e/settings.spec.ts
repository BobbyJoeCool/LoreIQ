// The Settings screen, read only: the model settings are app-wide, so changing
// them is tested on a stack of its own (models.settings.spec.ts).
import { expect, test } from './fixtures.ts'

test('Settings is in the header, and shows each mode’s model and keep-alive', async ({
  page,
  campaign,
}) => {
  await page.goto(`/campaigns/${campaign.id}/live`)
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page).toHaveURL('/settings')

  const live = page.getByRole('group', { name: 'Live' })
  const prep = page.getByRole('group', { name: 'Prep' })
  await expect(live.getByRole('combobox', { name: 'Model' })).toHaveValue('fake-model:latest')
  await expect(live.getByRole('combobox', { name: 'Keep loaded after use' })).toHaveValue('30m')
  await expect(prep.getByRole('combobox', { name: 'Keep loaded after use' })).toHaveValue('5m')
  await expect(live.getByText(/Context window: 4,096 tokens/)).toBeVisible()
  await expect(prep.getByText(/Context window: 8,192 tokens/)).toBeVisible()
  // The embedding model can't chat, so it isn't offered.
  await expect(live.getByRole('combobox', { name: 'Model' }).getByRole('option')).toHaveText([
    'fake-model:latest (8.0 GB, 12B)',
    'fake-small:latest (3.0 GB, 4B)',
  ])
  await expect(page.getByText(/Both models together need about/)).toBeVisible()
  // HailIQ isn't set up on this stack, so it can't be picked, and the screen says how.
  await expect(live.getByRole('option', { name: /HailIQ/ })).toBeDisabled()
  await expect(page.getByRole('region', { name: 'HailIQ' })).toContainText('HAILIQ_BASE_URL')
})

test('outside a campaign, Settings keeps the last campaign’s tabs (#98)', async ({ page, campaign }) => {
  await page.goto(`/campaigns/${campaign.id}/live`)
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page).toHaveURL('/settings')

  // Other workers open campaigns too, so which one is last isn't checked here.
  const tabs = page.getByRole('navigation')
  await expect(tabs.getByRole('link', { name: 'Chat' })).toBeVisible()
  await tabs.getByRole('link', { name: 'Live' }).click()
  await expect(page).toHaveURL(/\/campaigns\/\d+\/live$/)
})

test('settings that fail to load show a banner, and Retry recovers', async ({ page }) => {
  let failing = true
  await page.route('**/api/model-settings', (route) =>
    failing ? route.fulfill({ status: 500, body: 'boom' }) : route.continue(),
  )
  await page.goto('/settings')

  await expect(page.getByRole('alert').first()).toContainText('Something went wrong')
  failing = false
  await page.getByRole('button', { name: 'Retry' }).first().click()

  await expect(page.getByRole('group', { name: 'Live' })).toBeVisible()
})
