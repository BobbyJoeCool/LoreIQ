// Lore in chat: a campaign connected to the fixture vault (an invented world,
// tests/fixtures/vault) gets its notes into the Co-DM's prompt, and each reply
// says which notes it was given. The fake Ollama's [fake:lore] control replies
// with the entries named in its system message.
import { cp, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Campaign, type Page } from './fixtures.ts'

const FIXTURE_VAULT = join(import.meta.dirname, '..', '..', 'tests', 'fixtures', 'vault')

const box = (page: Page) => page.getByRole('textbox', { name: 'Message the Co-DM' })
const replies = (page: Page) => page.getByRole('article', { name: 'Co-DM' })

async function ask(page: Page, text: string) {
  await box(page).fill(text)
  await box(page).press('Enter')
  await expect(box(page)).toBeEnabled({ timeout: 15_000 })
}

async function connectVault(page: Page, campaign: Campaign) {
  const folder = join(await mkdtemp(join(tmpdir(), 'loreiq-vault-')), 'Vellmark')
  await cp(FIXTURE_VAULT, folder, { recursive: true })
  const response = await page.request.put(`/api/campaigns/${campaign.id}/vault`, {
    data: { path: folder },
  })
  expect(response.status()).toBe(200)
  await expect
    .poll(async () => (await (await page.request.get(`/api/campaigns/${campaign.id}/vault`)).json()).progress?.state, {
      timeout: 15_000,
    })
    .toBe('done')
}

test.describe('lore in chat', () => {
  test('a reply lists the vault notes it used, each linked to its entry', async ({ page, campaign }) => {
    await connectVault(page, campaign)
    await page.goto(`/campaigns/${campaign.id}/chat`)

    await ask(page, 'What does Borin Ironhand owe the guild? [fake:lore]')

    const reply = replies(page).last()
    // The fake Ollama names the lore entries it found in its system message.
    await expect(reply.locator('p').first()).toContainText('Lore: Borin Ironhand')
    const used = reply.getByText(/^Used:/)
    await expect(used).toContainText('Borin Ironhand')
    await reply.getByText('Why these notes').click()
    await expect(reply.locator('details li').first()).toContainText('Borin Ironhand: named in your message')

    await used.getByRole('link', { name: 'Borin Ironhand' }).click()
    await expect(page.getByRole('heading', { level: 2, name: 'Borin Ironhand' })).toBeVisible()
  })

  test('a campaign with no lore chats normally and says no notes were used', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)

    await ask(page, 'a shady innkeeper')

    const reply = replies(page).last()
    await expect(reply).toContainText('Here are three ideas about: a shady innkeeper')
    await expect(reply).toContainText('No campaign notes used')
  })
})
