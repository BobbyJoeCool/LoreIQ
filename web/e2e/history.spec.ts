// The History screen against the fake Ollama, which titles a chat
// '"About <first message>."' a moment after its first reply.
import { expect, test, type Page } from './fixtures.ts'

const box = (page: Page) => page.getByRole('textbox', { name: 'Message the Co-DM' })
const replies = (page: Page) => page.getByRole('article', { name: 'Co-DM' })
const saved = (page: Page) => page.getByRole('list', { name: 'Saved chats' }).getByRole('listitem')

async function chat(page: Page, message: string) {
  await expect(box(page)).toBeEnabled()
  await box(page).fill(message)
  await box(page).press('Enter')
  await expect(replies(page).last()).toContainText(`ideas about: ${message}`)
  await expect(box(page)).toBeEnabled()
}

test.describe('history', () => {
  test('lists saved chats newest first; the current one continues, older ones are read-only', async ({
    page,
    campaign,
  }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await chat(page, 'a rumor')
    await page.getByRole('button', { name: 'New chat' }).click()
    await chat(page, 'a tavern')

    await page.getByRole('navigation', { name: 'Campaign sections' }).getByRole('link', { name: 'History' }).click()
    await expect(page.getByRole('heading', { name: 'History' })).toBeVisible()
    // The model's titles arrive a moment after each reply; reload until both are in.
    await expect(async () => {
      await page.reload()
      await expect(saved(page).getByRole('link')).toHaveText(['About a tavern', 'About a rumor'], { timeout: 1000 })
    }).toPass()
    await expect(saved(page).first()).toContainText('Current')
    await expect(saved(page).first()).toContainText('Today')
    await expect(saved(page).last()).not.toContainText('Current')

    // The older chat opens read-only, with its reply and sources line.
    await saved(page).last().getByRole('link').click()
    await expect(page).toHaveURL(new RegExp(`/campaigns/${campaign.id}/history/\\d+$`))
    await expect(page.getByRole('heading', { name: 'About a rumor' })).toBeVisible()
    await expect(page.getByRole('article', { name: 'You' })).toHaveText('a rumor')
    await expect(replies(page)).toContainText('The wildcard.')
    await expect(page.getByText('No campaign notes used')).toBeVisible()
    await expect(page.getByText(/Older chats are read-only/)).toBeVisible()
    await expect(box(page)).toHaveCount(0)

    // The current chat opens on the Chat screen, where it continues.
    await page.getByRole('link', { name: '← All chats' }).click()
    await saved(page).first().getByRole('link').click()
    await expect(page).toHaveURL(new RegExp(`/campaigns/${campaign.id}/chat$`))
    await expect(page.getByRole('article', { name: 'You' })).toHaveText('a tavern')
    await chat(page, 'more')
    await expect(replies(page)).toHaveCount(2)
  })

  test('New chat leaves the last chat in the history, no longer current', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await chat(page, 'a rumor')
    await page.getByRole('button', { name: 'New chat' }).click()
    await expect(replies(page)).toHaveCount(0)

    await page.getByRole('link', { name: 'History' }).click()
    await expect(saved(page)).toHaveCount(1)
    await expect(saved(page).first()).not.toContainText('Current')
    await saved(page).first().getByRole('link').click()
    await expect(page.getByText(/Older chats are read-only/)).toBeVisible()
  })

  test('says when nothing is saved yet', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/history`)

    await expect(page.getByText(/Nothing saved yet/)).toBeVisible()
    await page.getByRole('link', { name: 'Start a chat' }).click()
    await expect(page).toHaveURL(new RegExp(`/campaigns/${campaign.id}/chat$`))
  })

  test('a list that fails to load shows a banner, and Retry recovers', async ({ page, campaign }) => {
    let failing = true
    await page.route(`**/api/campaigns/${campaign.id}/conversations`, (route) =>
      failing ? route.fulfill({ status: 500, body: 'boom' }) : route.continue(),
    )
    await page.goto(`/campaigns/${campaign.id}/history`)

    const retry = page.getByRole('button', { name: /retry/i })
    await expect(retry).toBeVisible()
    failing = false
    await retry.click()
    await expect(page.getByText(/Nothing saved yet/)).toBeVisible()
  })

  test('a cleared Live card stays in History, in its day of play', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/live`)
    await page.getByRole('button', { name: '🧑 NPC' }).click()
    const card = page.getByRole('article', { name: '🧑 NPC' })
    await expect(card).toContainText('The wildcard.')
    await page.getByRole('button', { name: 'Clear feed' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('They stay in History')
    await dialog.getByRole('button', { name: 'Clear feed' }).click()
    await expect(card).toHaveCount(0)

    await page.getByRole('navigation', { name: 'Campaign sections' }).getByRole('link', { name: 'History' }).click()
    // Still going, so not titled yet: "Live — <today>".
    const day = saved(page).filter({ hasText: /^Live — / })
    await expect(day).toHaveCount(1)
    await expect(day).toContainText('Live')
    await day.getByRole('link').click()

    await expect(page).toHaveURL(new RegExp(`/campaigns/${campaign.id}/history/live/\\d+$`))
    await expect(page.getByText(/Live play · 1 card/)).toBeVisible()
    await expect(page.getByRole('article', { name: '🧑 NPC' })).toContainText('The wildcard.')

    // Expand still opens a past card's option in the chat.
    await page.getByRole('button', { name: 'Expand option 1 in the chat' }).click()
    await expect(page).toHaveURL(new RegExp(`/campaigns/${campaign.id}/chat$`))
    await expect(page.getByRole('article', { name: 'You' }).last()).toHaveText('Tell me more about option 1.')
  })

  test('a Live day that no longer exists says so', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/history/live/999999`)
    await expect(page.getByRole('heading', { name: 'Day not found' })).toBeVisible()
  })

  test('a chat that no longer exists says so', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/history/999999`)

    await expect(page.getByRole('heading', { name: 'Chat not found' })).toBeVisible()
    await page.getByRole('link', { name: 'See all chats' }).click()
    await expect(page.getByRole('heading', { name: 'History' })).toBeVisible()
  })
})
