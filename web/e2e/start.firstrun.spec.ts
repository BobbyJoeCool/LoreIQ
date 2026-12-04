// Runs against the stack with its own database, so it can start with no campaigns.
import { createCampaign, expect, test } from './fixtures.ts'

// One worker, in order: every test here empties the same database.
test.describe.configure({ mode: 'default' })

test.beforeEach(async ({ request }) => {
  // This database belongs to these tests alone; empty it, even after a failed run.
  for (const campaign of await (await request.get('/api/campaigns')).json()) {
    await request.delete(`/api/campaigns/${campaign.id}`)
  }
})

test('first run creates a campaign and lands in its chat', async ({ page, uniqueName }) => {
  const name = uniqueName('Zaonus')
  await page.goto('/')

  await expect(page.getByRole('heading', { name: 'Welcome to LoreIQ' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Name' }).fill(name)
  await page.getByRole('button', { name: 'Create campaign' }).click()

  await expect(page).toHaveURL(/\/campaigns\/\d+\/chat$/)
  await expect(page.getByRole('button', { name: `Switch campaign, current: ${name}` })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Message the Co-DM' })).toBeVisible()
})

test('the start page opens the campaign opened most recently', async ({
  page,
  request,
  uniqueName,
}) => {
  const first = await createCampaign(request, uniqueName('First'))
  const second = await createCampaign(request, uniqueName('Second'))
  await page.goto(`/campaigns/${second.id}/chat`)
  await expect(page.getByRole('textbox', { name: 'Message the Co-DM' })).toBeVisible()
  await page.goto(`/campaigns/${first.id}/chat`)
  await expect(page.getByRole('textbox', { name: 'Message the Co-DM' })).toBeVisible()
  // Opening is recorded once the campaign loads; wait until the server has it.
  await expect
    .poll(async () => (await (await request.get('/api/campaigns')).json())[0].id)
    .toBe(first.id)

  await page.goto('/')

  await expect(page).toHaveURL(`/campaigns/${first.id}/chat`)
})
