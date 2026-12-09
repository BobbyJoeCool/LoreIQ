// Quick buttons at the start of a chat (#75): an empty chat offers the pack's
// buttons, a tap starts it with the button's Prep request (the fake Ollama
// replies "ideas about" the request's first line), and the chat shows the tap by
// its label. Typing in the box first sends that as the tap's context.
import { expect, test, type Page } from './fixtures.ts'

const box = (page: Page) => page.getByRole('textbox', { name: 'Message the Co-DM' })
const buttons = (page: Page) => page.getByRole('group', { name: 'Quick buttons' })
const replies = (page: Page) => page.getByRole('article', { name: 'Co-DM' })
const asked = (page: Page) => page.getByRole('article', { name: 'You' })

test.describe('quick buttons in the chat', () => {
  test('a tap starts the chat with the fuller Prep request, shown by its label', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await expect(buttons(page).getByRole('button')).toHaveText([
      '🧑 NPC',
      '🍺 Tavern',
      '👂 Rumor',
      '⚡ Complication',
      '🏷️ Name',
    ])

    await buttons(page).getByRole('button', { name: '🧑 NPC' }).click()

    await expect(replies(page)).toContainText('ideas about: Three new NPCs the DM could bring into the campaign.')
    await expect(asked(page)).toHaveText('🧑 NPC')
    await expect(buttons(page)).toHaveCount(0)
    await expect(box(page)).toBeEnabled() // the reply has finished

    await page.reload()
    await expect(asked(page)).toHaveText('🧑 NPC')
    await expect(replies(page)).toHaveCount(1)
    await expect(buttons(page)).toHaveCount(0)
  })

  test('what is typed goes with the tap as its context', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await box(page).fill('a dwarf smith')

    await buttons(page).getByRole('button', { name: '🍺 Tavern' }).click()

    await expect(asked(page)).toHaveText('🍺 Tavern — a dwarf smith')
    await expect(replies(page)).toContainText('ideas about: Three taverns or inns')
    await expect(box(page)).toHaveValue('')

    // The saved chat reads the same in the History.
    await expect(box(page)).toBeEnabled()
    await page.goto(`/campaigns/${campaign.id}/history`)
    await page.getByRole('list', { name: 'Saved chats' }).getByRole('link').first().click()
    await expect(asked(page)).toHaveText('🍺 Tavern — a dwarf smith')
  })

  test('the buttons come back with New chat, and a follow-up continues the tapped chat', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await buttons(page).getByRole('button', { name: '👂 Rumor' }).click()
    await expect(replies(page)).toHaveCount(1)
    await expect(box(page)).toBeEnabled()

    await box(page).fill('make the second one darker')
    await box(page).press('Enter')
    await expect(replies(page)).toHaveCount(2)
    await expect(replies(page).last()).toContainText('ideas about: make the second one darker')

    await page.getByRole('button', { name: 'New chat' }).click()
    await expect(buttons(page)).toBeVisible()
  })

  test('a context longer than one line disables the buttons', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await box(page).fill('x'.repeat(201))

    await expect(buttons(page).getByRole('button', { name: '🧑 NPC' })).toBeDisabled()
    await expect(page.getByText(/at most 200 characters/)).toBeVisible()

    await box(page).fill('x'.repeat(200))
    await expect(buttons(page).getByRole('button', { name: '🧑 NPC' })).toBeEnabled()
  })
})
