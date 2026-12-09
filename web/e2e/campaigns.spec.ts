// Campaigns: the list, its dialogs, the header switcher, and campaign routes.
import { createCampaign, expect, test, type Page } from './fixtures.ts'

const switcher = (page: Page, name: string) =>
  page.getByRole('button', { name: `Switch campaign, current: ${name}` })

test.describe('campaigns', () => {
  test('create a campaign from the list and open its chat', async ({ page, uniqueName }) => {
    const name = uniqueName('Tidewatch')
    await page.goto('/campaigns')

    await page.getByRole('button', { name: 'New campaign' }).click()
    const dialog = page.getByRole('dialog', { name: 'New campaign' })
    await dialog.getByRole('textbox', { name: 'Name' }).fill(name)
    await dialog.getByRole('textbox', { name: /Description/ }).fill('A port city on the edge of the map.')
    await dialog.getByRole('button', { name: 'Create campaign' }).click()

    await expect(dialog).toBeHidden()
    const item = page.getByRole('listitem').filter({ hasText: name })
    await expect(item).toContainText('A port city on the edge of the map.')
    await expect(item).toContainText('0 lore entries')

    await item.getByRole('link', { name, exact: true }).click()

    await expect(page).toHaveURL(/\/campaigns\/\d+\/chat$/)
    await expect(switcher(page, name)).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Message the Co-DM' })).toBeVisible()
  })

  test('switch between campaigns with the header switcher', async ({ page, request, uniqueName }) => {
    const alpha = await createCampaign(request, uniqueName('Alpha'))
    const beta = await createCampaign(request, uniqueName('Beta'))
    await page.goto(`/campaigns/${alpha.id}/chat`)

    await switcher(page, alpha.name).click()
    await page.getByRole('link', { name: beta.name }).click()

    await expect(page).toHaveURL(`/campaigns/${beta.id}/chat`)
    await expect(switcher(page, beta.name)).toBeVisible()

    await switcher(page, beta.name).click()
    await page.getByRole('link', { name: 'All campaigns…' }).click()

    await expect(page).toHaveURL('/campaigns')
    await expect(page.getByRole('heading', { name: 'Campaigns' })).toBeVisible()
  })

  test('switching campaigns mid-reply stops the reply and keeps what arrived', async ({ page, request, uniqueName }) => {
    const alpha = await createCampaign(request, uniqueName('Alpha'))
    const beta = await createCampaign(request, uniqueName('Beta'))
    await page.goto(`/campaigns/${alpha.id}/chat`)
    const box = page.getByRole('textbox', { name: 'Message the Co-DM' })
    await box.fill('a long story [fake:slow]')
    await box.press('Enter')
    await expect(page.getByRole('article', { name: 'Co-DM' })).toContainText('Here are')

    const cancelled = page.waitForEvent('requestfailed', (failed) =>
      failed.url().endsWith(`/api/campaigns/${alpha.id}/chat`),
    )
    await switcher(page, alpha.name).click()
    await page.getByRole('link', { name: beta.name }).click()

    await cancelled
    await expect(switcher(page, beta.name)).toBeVisible()

    // Back in Alpha, what arrived is still there, marked as stopped.
    await switcher(page, beta.name).click()
    await page.getByRole('link', { name: alpha.name }).click()
    const reply = page.getByRole('article', { name: 'Co-DM' })
    await expect(reply).toContainText('Here are')
    await expect(reply).toContainText('Stopped')
  })

  test('rename a campaign', async ({ page, campaign, uniqueName }) => {
    const renamed = uniqueName('Renamed')
    await page.goto('/campaigns')

    await page.getByRole('button', { name: `Rename ${campaign.name}` }).click()
    const dialog = page.getByRole('dialog', { name: 'Edit campaign' })
    await dialog.getByRole('textbox', { name: 'Name' }).fill(renamed)
    await dialog.getByRole('button', { name: 'Save' }).click()

    await expect(dialog).toBeHidden()
    await expect(page.getByRole('link', { name: renamed, exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: campaign.name, exact: true })).toHaveCount(0)

    await page.getByRole('link', { name: renamed, exact: true }).click()
    await expect(switcher(page, renamed)).toBeVisible()
  })

  test('delete a campaign only after typing its name', async ({ page, campaign }) => {
    await page.goto('/campaigns')

    await page.getByRole('button', { name: `Delete ${campaign.name}` }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete campaign' })
    await expect(dialog).toContainText(`Delete "${campaign.name}"? This can't be undone.`)
    const confirm = dialog.getByRole('button', { name: 'Delete campaign' })
    const typed = dialog.getByRole('textbox', { name: "Type the campaign's name to confirm" })

    await expect(confirm).toBeDisabled()
    await typed.fill(campaign.name.toUpperCase())
    await expect(confirm).toBeDisabled()
    await typed.fill(campaign.name)
    await confirm.click()

    await expect(dialog).toBeHidden()
    await expect(page.getByRole('link', { name: campaign.name })).toHaveCount(0)

    await page.goto(`/campaigns/${campaign.id}/chat`)
    await expect(page.getByRole('heading', { name: 'Campaign not found' })).toBeVisible()
  })

  test('a duplicate name shows its error under the Name field', async ({ page, campaign }) => {
    await page.goto('/campaigns')

    await page.getByRole('button', { name: 'New campaign' }).click()
    const dialog = page.getByRole('dialog', { name: 'New campaign' })
    const name = dialog.getByRole('textbox', { name: 'Name' })
    await name.fill(campaign.name.toLowerCase())
    await dialog.getByRole('button', { name: 'Create campaign' }).click()

    await expect(name).toHaveAccessibleDescription(
      `A campaign called "${campaign.name.toLowerCase()}" already exists.`,
    )
    await expect(dialog).toBeVisible()
  })

  test('reloading keeps the campaign', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}`)
    await expect(page).toHaveURL(`/campaigns/${campaign.id}/chat`)

    await page.reload()

    await expect(page).toHaveURL(`/campaigns/${campaign.id}/chat`)
    await expect(switcher(page, campaign.name)).toBeVisible()
  })

  test('a missing campaign shows "Campaign not found"', async ({ page }) => {
    await page.goto('/campaigns/999999999/chat')

    await expect(page.getByRole('heading', { name: 'Campaign not found' })).toBeVisible()
    await page.getByRole('link', { name: 'See all campaigns' }).click()
    await expect(page).toHaveURL('/campaigns')
  })

  test('the list shows the server banner when the API is down, and Retry recovers', async ({
    page,
    campaign,
  }) => {
    await page.route('**/api/campaigns', (route) => route.abort())
    await page.goto('/campaigns')

    await expect(page.getByRole('alert')).toContainText(
      "Can't reach the LoreIQ server. Make sure it's running, then press Retry.",
    )

    await page.unroute('**/api/campaigns')
    await page.getByRole('button', { name: 'Retry' }).click()

    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByRole('link', { name: campaign.name, exact: true })).toBeVisible()
  })

  test('the start page shows the server banner when the API is down, and Retry recovers', async ({
    page,
    campaign,
  }) => {
    await page.route('**/api/campaigns', (route) => route.abort())
    await page.goto('/')

    await expect(page.getByRole('alert')).toContainText(
      "Can't reach the LoreIQ server. Make sure it's running, then press Retry.",
    )

    await page.unroute('**/api/campaigns')
    await page.getByRole('button', { name: 'Retry' }).click()

    // The start page opens a campaign: the most recent one, which may be another worker's.
    await expect(page).toHaveURL(/\/campaigns\/\d+\/chat$/)
    expect(campaign.id).toBeGreaterThan(0)
  })

  test('an unknown page says so', async ({ page }) => {
    await page.goto('/no/such/page')

    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  })
})
