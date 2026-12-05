// The Live screen against the fake Ollama. A quick button sends its template,
// so the fake's reply is "Here are three ideas about: <template>", then three
// numbered options with bold titles.
import { expect, test, type Page } from './fixtures.ts'

const feed = (page: Page) => page.getByRole('region', { name: 'Live feed' })
const cards = (page: Page) => feed(page).getByRole('article')
const context = (page: Page) => page.getByRole('textbox', { name: /Context/ })

const BUTTONS = ['🧑 NPC', '🍺 Tavern', '👂 Rumor', '⚡ Complication', '🏷️ Name']

test.describe('live', () => {
  test.beforeEach(async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/live`)
  })

  test('each quick button returns a card with three options', async ({ page }) => {
    await expect(page.getByText(/Tap a button for three quick ideas/)).toBeVisible()
    for (const [index, name] of BUTTONS.entries()) {
      await page.getByRole('button', { name, exact: true }).click()
      await expect(cards(page)).toHaveCount(index + 1)
      const card = cards(page).first()
      await expect(card.getByRole('heading')).toHaveText(name)
      await expect(card.getByRole('listitem')).toHaveCount(3)
      await expect(card).toContainText('The wildcard.')
      await expect(page.getByRole('button', { name, exact: true })).toBeEnabled()
    }
  })

  test('the context goes with the next tap, and the feed survives a reload', async ({ page }) => {
    await context(page).fill('in Brinemoor')
    await page.getByRole('button', { name: '🍺 Tavern' }).click()

    const card = cards(page).first()
    await expect(card).toContainText('“in Brinemoor”')
    await expect(card).toContainText('The DM adds: in Brinemoor')
    await expect(context(page)).toHaveValue('')

    await page.reload()
    await expect(cards(page)).toHaveCount(1)
    await expect(cards(page).first()).toContainText('“in Brinemoor”')
    await expect(cards(page).first().getByRole('listitem')).toHaveCount(3)
  })

  test('Again adds a new card on top with the same button and context', async ({ page }) => {
    await context(page).fill('a dwarf')
    await page.getByRole('button', { name: '🏷️ Name' }).click()
    await expect(cards(page)).toHaveCount(1)

    await cards(page).first().getByRole('button', { name: 'Again' }).click()
    await expect(cards(page)).toHaveCount(2)
    await expect(cards(page).first()).toContainText('“a dwarf”')
    await expect(cards(page).nth(1)).toContainText('“a dwarf”')
  })

  test('Expand opens the option in a new chat conversation', async ({ page, campaign }) => {
    await page.getByRole('button', { name: '🧑 NPC' }).click()
    await expect(cards(page)).toHaveCount(1)

    await cards(page).first().getByRole('button', { name: 'Expand option 2 in the chat' }).click()

    await expect(page).toHaveURL(`/campaigns/${campaign.id}/chat`)
    const you = page.getByRole('article', { name: 'You' })
    await expect(you.first()).toHaveText('NPC')
    await expect(you.last()).toHaveText('Tell me more about option 2.')
    await expect(page.getByRole('article', { name: 'Co-DM' }).last()).toContainText(
      'Here are three ideas about: Tell me more about option 2.',
    )
  })

  test('Clear feed empties it after confirming', async ({ page }) => {
    await page.getByRole('button', { name: '🧑 NPC' }).click()
    await expect(cards(page)).toHaveCount(1)

    await page.getByRole('button', { name: 'Clear feed' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Clear feed' }).click()

    await expect(cards(page)).toHaveCount(0)
    await page.reload()
    await expect(page.getByText(/Tap a button for three quick ideas/)).toBeVisible()
  })

  test('Stop keeps what arrived as a stopped card', async ({ page }) => {
    await context(page).fill('[fake:slow]')
    await page.getByRole('button', { name: '⚡ Complication' }).click()

    await expect(cards(page).first()).toContainText('Here are')
    await expect(page.getByRole('button', { name: '🧑 NPC' })).toBeDisabled()
    await page.getByRole('button', { name: 'Stop' }).click()

    await expect(cards(page).first()).toContainText('Stopped')
    await expect(page.getByRole('button', { name: '🧑 NPC' })).toBeEnabled()
    await page.reload()
    await expect(cards(page)).toHaveCount(1)
    await expect(cards(page).first()).toContainText('Stopped')
    await expect(cards(page).first()).not.toContainText('The wildcard.')
  })

  test('a reply that breaks partway explains and saves no card', async ({ page }) => {
    await context(page).fill('[fake:error]')
    await page.getByRole('button', { name: '👂 Rumor' }).click()

    await expect(page.getByRole('alert')).toContainText('fake failure partway through the reply')
    await expect(cards(page)).toHaveCount(0)
    await page.reload()
    await expect(cards(page)).toHaveCount(0)
  })
})
