// Prep actions on an empty chat (step 6.1): each fills its template from the
// DM's answers and starts the chat (the fake Ollama replies "ideas about" the
// request's first line). Loose threads and Recap to prep read the campaign's
// session recaps, so they wait for one.
import type { APIRequestContext } from '@playwright/test'
import { expect, test, type Page } from './fixtures.ts'

const actions = (page: Page) => page.getByRole('group', { name: 'Prep actions' })
const replies = (page: Page) => page.getByRole('article', { name: 'Co-DM' })
const asked = (page: Page) => page.getByRole('article', { name: 'You' })
const box = (page: Page) => page.getByRole('textbox', { name: 'Message the Co-DM' })

async function addRecap(request: APIRequestContext, campaignId: number, name: string, body: string) {
  const response = await request.post(`/api/campaigns/${campaignId}/lore`, {
    data: { type: 'recap', name, body },
  })
  expect(response.status()).toBe(201)
}

test.describe('Prep actions in the chat', () => {
  test('Consequences asks what the party did and starts the chat', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await actions(page).getByRole('button', { name: '🎲 Consequences' }).click()
    const dialog = page.getByRole('dialog', { name: '🎲 Consequences' })

    await dialog.getByRole('button', { name: 'Start' }).click()
    await expect(dialog.getByRole('alert')).toHaveText('Answer “What did the party do?”.')
    await dialog.getByRole('textbox', { name: 'What did the party do?' }).fill('They burned the warehouse')
    await dialog.getByRole('button', { name: 'Start' }).click()

    await expect(asked(page)).toHaveText('🎲 Consequences — They burned the warehouse')
    await expect(replies(page)).toContainText('ideas about: The party did this: They burned the warehouse')
    await expect(actions(page)).toHaveCount(0)
    await expect(box(page)).toBeEnabled()

    await page.reload()
    await expect(asked(page)).toHaveText('🎲 Consequences — They burned the warehouse')
  })

  test('Generate takes a choice and an optional hint', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await actions(page).getByRole('button', { name: '✨ Generate' }).click()
    const dialog = page.getByRole('dialog', { name: '✨ Generate' })
    await dialog.getByRole('radio', { name: 'Encounter' }).check()
    await dialog.getByRole('textbox', { name: 'Hint (optional)' }).fill('in the marsh')
    await dialog.getByRole('button', { name: 'Start' }).click()

    await expect(asked(page)).toHaveText('✨ Generate — Encounter: in the marsh')
    await expect(replies(page)).toContainText('ideas about: Generate three of these for the campaign: Encounter.')
  })

  test('the recap actions wait for a recap, then read them', async ({ page, request, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await expect(page.getByText('Loose threads and Recap to prep need a session recap in the lore.')).toBeVisible()
    await expect(actions(page).getByRole('button', { name: '🧵 Loose threads' })).toBeDisabled()

    await addRecap(request, campaign.id, 'Session 10', 'The letter stayed sealed.')
    await addRecap(request, campaign.id, 'Session 2', 'They reached Brinemoor.')
    await page.reload()
    await actions(page).getByRole('button', { name: '🧵 Loose threads' }).click()

    await expect(asked(page)).toHaveText('🧵 Loose threads')
    await expect(replies(page)).toContainText('ideas about: The notes above include')
    await expect(replies(page)).toContainText('Used: Session 2, Session 10')
    await expect(box(page)).toBeEnabled()

    await page.getByRole('button', { name: 'New chat' }).click()
    await actions(page).getByRole('button', { name: '📜 Recap to prep' }).click()
    const dialog = page.getByRole('dialog', { name: '📜 Recap to prep' })
    await expect(dialog.getByRole('combobox', { name: 'Recap' })).toHaveValue(/\d+/)
    await expect(dialog.getByRole('combobox', { name: 'Recap' }).locator('option:checked')).toHaveText('Session 10')
    await dialog.getByRole('button', { name: 'Start' }).click()

    await expect(asked(page)).toHaveText('📜 Recap to prep — Session 10')
    await expect(replies(page)).toContainText('Used: Session 10')
  })
})
