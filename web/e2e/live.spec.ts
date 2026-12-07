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
      // Newest at the bottom (D105).
      const card = cards(page).last()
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

  test('an expanded chat is saved with its card, and a reload brings both back', async ({ page, campaign }) => {
    await page.getByRole('button', { name: '🧑 NPC' }).click()
    await expect(cards(page)).toHaveCount(1)
    await cards(page).first().getByRole('button', { name: 'Expand option 2 in the chat' }).click()
    await expect(page).toHaveURL(`/campaigns/${campaign.id}/chat`)
    const replies = page.getByRole('article', { name: 'Co-DM' })
    await expect(replies.last()).toContainText('Here are three ideas about: Tell me more about option 2.')
    // Reload only once the reply has finished: a reload mid-stream opens the chat
    // from before, and the new one is saved a moment later.
    await expect(page.getByRole('textbox', { name: 'Message the Co-DM' })).toBeEnabled()

    await page.reload()

    const you = page.getByRole('article', { name: 'You' })
    await expect(you.first()).toHaveText('NPC')
    await expect(you.last()).toHaveText('Tell me more about option 2.')
    await expect(replies).toHaveCount(2)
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

  test('on a phone held upright, the buttons stay in reach under the newest card', async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) > 640, 'phone portrait only')
    for (const name of ['🧑 NPC', '🍺 Tavern', '👂 Rumor']) {
      await page.getByRole('button', { name, exact: true }).click()
      await expect(page.getByRole('button', { name, exact: true })).toBeEnabled()
    }
    await expect(cards(page)).toHaveCount(3)

    // The feed scrolls; the buttons, context line and newest card don't need to.
    for (const name of BUTTONS) {
      await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
    }
    await expect(context(page)).toBeInViewport({ ratio: 1 })
    await expect(cards(page).last().getByRole('button', { name: 'Again' })).toBeInViewport()
    const feedBox = await feed(page).boundingBox()
    const npcBox = await page.getByRole('button', { name: '🧑 NPC' }).boundingBox()
    expect(npcBox!.y).toBeGreaterThan(feedBox!.y + feedBox!.height - 1)

    // One-row header: switcher, tabs and a gear for Settings (D107).
    const header = page.getByRole('banner')
    expect((await header.boundingBox())!.height).toBeLessThan(64)
    await expect(header.getByRole('link', { name: 'Settings' })).toBeInViewport()
    await expect(header.getByRole('link', { name: 'Live' })).toHaveAttribute('aria-current', 'page')
  })

  test('with room for two columns, the buttons sit left of the feed', async ({ page }) => {
    await page.setViewportSize({ width: 915, height: 412 }) // a phone on its side
    await page.getByRole('button', { name: '🍺 Tavern' }).click()
    await expect(cards(page)).toHaveCount(1)

    const controls = (await page.getByRole('form', { name: 'Quick buttons' }).boundingBox())!
    const feedBox = (await feed(page).boundingBox())!
    expect(controls.x + controls.width).toBeLessThanOrEqual(feedBox.x + 1)
    for (const name of BUTTONS) {
      await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
    }
  })
})
