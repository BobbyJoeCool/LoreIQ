// The chat belongs to the campaign in the URL (D33), and each campaign keeps its
// own conversation (D34), saved on the server since Phase 5. The fake Ollama's
// [fake:campaign] control replies with the campaign named in the system message.
import { createCampaign, expect, test, type Page } from './fixtures.ts'

const box = (page: Page) => page.getByRole('textbox', { name: 'Message the Co-DM' })
const replies = (page: Page) => page.getByRole('article', { name: 'Co-DM' })

async function ask(page: Page, text: string) {
  await box(page).fill(text)
  await box(page).press('Enter')
  await expect(box(page)).toBeEnabled()
}

async function switchTo(page: Page, from: string, to: string) {
  await page.getByRole('button', { name: `Switch campaign, current: ${from}` }).click()
  await page.getByRole('link', { name: to }).click()
  await expect(page.getByRole('button', { name: `Switch campaign, current: ${to}` })).toBeVisible()
}

test('the model is told which campaign it is in', async ({ page, request, uniqueName }) => {
  const alpha = await createCampaign(request, uniqueName('Alpha'))
  const beta = await createCampaign(request, uniqueName('Beta'), 'A drowned kingdom.')
  await page.goto(`/campaigns/${alpha.id}/chat`)

  await ask(page, 'where are we? [fake:campaign]')
  await expect(replies(page).last().locator('p').first()).toHaveText(`Campaign: ${alpha.name}`)

  await switchTo(page, alpha.name, beta.name)
  await ask(page, 'and now? [fake:campaign]')
  await expect(replies(page).last().locator('p').first()).toHaveText(`Campaign: ${beta.name}`)
})

test('each campaign keeps its own conversation', async ({ page, request, uniqueName }) => {
  const alpha = await createCampaign(request, uniqueName('Alpha'))
  const beta = await createCampaign(request, uniqueName('Beta'))
  await page.goto(`/campaigns/${alpha.id}/chat`)
  await ask(page, 'an innkeeper')
  await expect(replies(page)).toHaveCount(1)
  await box(page).fill('half a thought')

  await switchTo(page, alpha.name, beta.name)
  await expect(replies(page)).toHaveCount(0)
  await expect(box(page)).toHaveValue('')
  await ask(page, 'a smuggler')

  await switchTo(page, beta.name, alpha.name)
  await expect(replies(page)).toHaveCount(1)
  await expect(replies(page)).toContainText('ideas about: an innkeeper')
  await expect(box(page)).toHaveValue('half a thought')
})

test("reloading brings back each campaign's own latest chat (Phase 5; was D7)", async ({ page, request, uniqueName }) => {
  const alpha = await createCampaign(request, uniqueName('Alpha'))
  const beta = await createCampaign(request, uniqueName('Beta'))
  await page.goto(`/campaigns/${alpha.id}/chat`)
  await ask(page, 'an innkeeper')
  await expect(replies(page)).toContainText('The wildcard.')
  await page.goto(`/campaigns/${beta.id}/chat`)
  await ask(page, 'a smuggler')
  await expect(replies(page)).toContainText('The wildcard.')
  await expect(box(page)).toBeEnabled() // the reply finished, so it's saved

  await page.reload()
  await expect(replies(page)).toHaveCount(1)
  await expect(replies(page)).toContainText('ideas about: a smuggler')

  await page.goto(`/campaigns/${alpha.id}/chat`)
  await expect(replies(page)).toHaveCount(1)
  await expect(replies(page)).toContainText('ideas about: an innkeeper')
})
