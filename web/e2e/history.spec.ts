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

    // The current chat's page leads on to the Chat screen, where it continues.
    await page.getByRole('link', { name: '← All chats' }).click()
    await saved(page).first().getByRole('link').click()
    await expect(page.getByText('This is your current chat.')).toBeVisible()
    await page.getByRole('link', { name: 'Continue it on the Chat screen' }).click()
    await expect(page).toHaveURL(new RegExp(`/campaigns/${campaign.id}/chat$`))
    await expect(page.getByRole('article', { name: 'You' })).toHaveText('a tavern')
    await chat(page, 'more')
    await expect(replies(page)).toHaveCount(2)
  })

  test('marks a chat started in the Obsidian plugin', async ({ page, campaign, request }) => {
    // The plugin's request as Obsidian sends it: from this Mac, with Obsidian's origin.
    const response = await request.post(`/api/campaigns/${campaign.id}/chat`, {
      headers: { origin: 'app://obsidian.md' },
      data: { message: 'from the desk' },
    })
    expect(response.ok()).toBe(true)
    expect(response.headers()['access-control-allow-origin']).toBe('app://obsidian.md')
    await response.body()
    // The Chat screen continues the newest chat, the plugin's included: start a new one.
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await expect(page.getByRole('article', { name: 'You' })).toHaveText('from the desk')
    await page.getByRole('button', { name: 'New chat' }).click()
    await chat(page, 'from the web')

    await page.goto(`/campaigns/${campaign.id}/history`)
    await expect(saved(page)).toHaveCount(2)
    const fromObsidian = saved(page).filter({ hasText: /from the desk/ })
    await expect(fromObsidian.getByText('Obsidian', { exact: true })).toBeVisible()
    await expect(saved(page).filter({ hasText: /from the web/ }).getByText('Obsidian', { exact: true })).toHaveCount(0)

    await fromObsidian.getByRole('link').click()
    await expect(page.getByText('Obsidian', { exact: true })).toBeVisible()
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

  // --- Renaming and deleting (Mac only) ---------------------------------------------------

  test('renames an older chat, and deletes it after confirming', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await chat(page, 'a rumor')
    await page.getByRole('button', { name: 'New chat' }).click()
    await chat(page, 'a tavern')
    await page.getByRole('link', { name: 'History' }).click()
    await saved(page).last().getByRole('link').click()

    await page.getByRole('button', { name: 'Rename' }).click()
    const rename = page.getByRole('dialog', { name: 'Rename chat' })
    await rename.getByRole('textbox', { name: 'Title' }).fill('The smuggler at the docks')
    await rename.getByRole('button', { name: 'Save' }).click()
    await expect(rename).toBeHidden()
    await expect(page.getByRole('heading', { level: 2, name: 'The smuggler at the docks' })).toBeVisible()
    // Saved on the server, and the model's title doesn't replace it.
    await page.reload()
    await expect(page.getByRole('heading', { level: 2, name: 'The smuggler at the docks' })).toBeVisible()

    // Cancel keeps it; Delete chat deletes it.
    await page.getByRole('button', { name: 'Delete' }).click()
    const remove = page.getByRole('dialog', { name: 'Delete chat' })
    await expect(remove).toContainText('Delete “The smuggler at the docks”? Its messages are deleted too.')
    await remove.getByRole('button', { name: 'Cancel' }).click()
    await expect(remove).toBeHidden()
    await page.getByRole('button', { name: 'Delete' }).click()
    await remove.getByRole('button', { name: 'Delete chat' }).click()

    await expect(page).toHaveURL(new RegExp(`/campaigns/${campaign.id}/history$`))
    await expect(saved(page)).toHaveCount(1)
    await expect(page.getByRole('link', { name: 'The smuggler at the docks' })).toHaveCount(0)
  })

  test('deleting the current chat leaves the Chat screen ready for a new one', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await chat(page, 'a rumor')
    await page.getByRole('link', { name: 'History' }).click()
    await saved(page).first().getByRole('link').click()

    await page.getByRole('button', { name: 'Delete' }).click()
    const remove = page.getByRole('dialog', { name: 'Delete chat' })
    await expect(remove).toContainText("It's your current chat, so the Chat screen starts a new one.")
    await remove.getByRole('button', { name: 'Delete chat' }).click()
    await expect(page.getByText(/Nothing saved yet/)).toBeVisible()

    await page.getByRole('navigation', { name: 'Campaign sections' }).getByRole('link', { name: 'Chat' }).click()
    await expect(replies(page)).toHaveCount(0)
    await chat(page, 'a fresh start')
    await page.getByRole('link', { name: 'History' }).click()
    await expect(saved(page)).toHaveCount(1)
    await expect(saved(page).first()).toContainText('Current')
  })

  test('renames a Live day, and deleting it takes its cards off the Live screen', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/live`)
    await page.getByRole('button', { name: '🧑 NPC' }).click()
    await expect(page.getByRole('article', { name: '🧑 NPC' })).toContainText('The wildcard.')
    await page.getByRole('navigation', { name: 'Campaign sections' }).getByRole('link', { name: 'History' }).click()
    await saved(page).filter({ hasText: /^Live — / }).getByRole('link').click()

    await page.getByRole('button', { name: 'Rename' }).click()
    const rename = page.getByRole('dialog', { name: 'Rename Live day' })
    await rename.getByRole('textbox', { name: 'Title' }).fill('Ambush at the docks')
    await rename.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('heading', { level: 2, name: 'Ambush at the docks' })).toBeVisible()
    await page.getByRole('link', { name: '← All chats' }).click()
    await expect(saved(page).first()).toContainText('Ambush at the docks')
    await expect(saved(page).first()).toContainText('Live')

    await saved(page).first().getByRole('link').click()
    await page.getByRole('button', { name: 'Delete' }).click()
    const remove = page.getByRole('dialog', { name: 'Delete Live day' })
    await expect(remove).toContainText('Its 1 card is deleted too, including any still on the Live screen.')
    await remove.getByRole('button', { name: 'Delete Live day' }).click()
    await expect(page.getByText(/Nothing saved yet/)).toBeVisible()

    await page.getByRole('navigation', { name: 'Campaign sections' }).getByRole('link', { name: 'Live' }).click()
    await expect(page.getByRole('button', { name: '🧑 NPC' })).toBeVisible()
    await expect(page.getByRole('article')).toHaveCount(0)
  })

  test('an empty title is refused', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await chat(page, 'a rumor')
    await page.getByRole('link', { name: 'History' }).click()
    await saved(page).first().getByRole('link').click()
    await page.getByRole('button', { name: 'Rename' }).click()
    const rename = page.getByRole('dialog', { name: 'Rename chat' })

    await rename.getByRole('textbox', { name: 'Title' }).fill('   ')
    await rename.getByRole('button', { name: 'Save' }).click()

    await expect(rename.getByText('Enter a title.')).toBeVisible()
    await expect(rename).toBeVisible()
  })

  // Pairing needs a request from another address, so the server tests cover the
  // refusal (mac_only); here the browser is told it's a paired phone.
  test('a paired phone sees saved chats and Live days without Rename or Delete', async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
    await chat(page, 'a rumor')
    await page.goto(`/campaigns/${campaign.id}/live`)
    await page.getByRole('button', { name: '🧑 NPC' }).click()
    await expect(page.getByRole('article', { name: '🧑 NPC' })).toContainText('The wildcard.')
    await page.route('**/api/access', (route) => route.fulfill({ json: { device: 'paired', lan: true } }))

    await page.goto(`/campaigns/${campaign.id}/history`)
    await saved(page).filter({ hasNotText: /^Live — / }).getByRole('link').click()
    await expect(page.getByRole('article', { name: 'You' })).toHaveText('a rumor')
    await expect(page.getByRole('button', { name: 'Rename' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0)

    await page.getByRole('link', { name: '← All chats' }).click()
    await saved(page).filter({ hasText: /^Live — / }).getByRole('link').click()
    await expect(page.getByRole('article', { name: '🧑 NPC' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Rename' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0)
  })
})
