// The chat screen against the fake Ollama. Its replies are "Here are three
// ideas about: <message>", then three numbered options with bold titles.
import { expect, test, type Page } from './fixtures.ts'

const box = (page: Page) => page.getByRole('textbox', { name: 'Message the Co-DM' })
const replies = (page: Page) => page.getByRole('article', { name: 'Co-DM' })

test.describe('chat', () => {
  test.beforeEach(async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
  })

  test('send a message and watch the reply stream in', async ({ page }) => {
    await box(page).fill('a shady innkeeper')
    await box(page).press('Enter')

    await expect(page.getByRole('article', { name: 'You' })).toHaveText('a shady innkeeper')
    const reply = replies(page).last()
    await expect(reply).toContainText('Here are three ideas about: a shady innkeeper')
    await expect(reply).toContainText('The wildcard.')
    // Markdown is rendered: the option titles are bold, in a numbered list.
    await expect(reply.locator('strong').first()).toHaveText('The obvious choice.')
    await expect(reply.locator('li')).toHaveCount(3)
    await expect(box(page)).toBeEnabled()
    await expect(box(page)).toHaveValue('')
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('a follow-up keeps the conversation', async ({ page }) => {
    await box(page).fill('an NPC')
    await box(page).press('Enter')
    await expect(replies(page).last()).toContainText('The wildcard.')

    await box(page).fill('make it spookier')
    await page.getByRole('button', { name: 'Send' }).click()

    await expect(replies(page)).toHaveCount(2)
    await expect(replies(page).last()).toContainText('ideas about: make it spookier')
  })

  test('Send is disabled until there is something to send', async ({ page }) => {
    const send = page.getByRole('button', { name: 'Send' })
    await expect(send).toBeDisabled()

    await box(page).fill('   ')
    await expect(send).toBeDisabled()

    await box(page).fill('a rumor')
    await expect(send).toBeEnabled()
  })

  test('Stop mid-reply keeps the partial text', async ({ page }) => {
    await box(page).fill('a long story [fake:slow]')
    await box(page).press('Enter')

    const reply = replies(page).last()
    await expect(reply).toContainText('Here are')
    await expect(box(page)).toBeDisabled()
    await page.getByRole('button', { name: 'Stop' }).click()

    await expect(reply).toContainText('Stopped')
    await expect(reply).not.toContainText('The wildcard.')
    await expect(box(page)).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
  })

  test('a reply that breaks partway keeps its text and explains', async ({ page }) => {
    await box(page).fill('a rumor [fake:error]')
    await box(page).press('Enter')

    await expect(replies(page).last()).toContainText('Stopped early')
    await expect(page.getByRole('alert')).toContainText(
      'The reply stopped early: fake failure partway through the reply. Try sending again.',
    )
  })

  test('a stopped reply is saved: a reload shows it marked Stopped', async ({ page }) => {
    await box(page).fill('a long story [fake:slow]')
    await box(page).press('Enter')
    await expect(replies(page).last()).toContainText('Here are')
    await page.getByRole('button', { name: 'Stop' }).click()
    await expect(replies(page).last()).toContainText('Stopped')

    await page.reload()

    await expect(page.getByRole('article', { name: 'You' })).toHaveText('a long story [fake:slow]')
    await expect(replies(page).last()).toContainText('Stopped')
  })
})

test.describe('saved chats', () => {
  test.beforeEach(async ({ page, campaign }) => {
    await page.goto(`/campaigns/${campaign.id}/chat`)
  })

  test('a reload brings back the chat, and it carries on where it left off', async ({ page }) => {
    await box(page).fill('an NPC')
    await box(page).press('Enter')
    await expect(replies(page).last()).toContainText('The wildcard.')
    await expect(box(page)).toBeEnabled() // the reply finished, so it's saved

    await page.reload()

    await expect(page.getByRole('article', { name: 'You' })).toHaveText('an NPC')
    await expect(replies(page)).toHaveCount(1)
    await box(page).fill('make it spookier')
    await box(page).press('Enter')
    await expect(replies(page)).toHaveCount(2)
    await expect(replies(page).last()).toContainText('ideas about: make it spookier')
  })

  test('New chat starts fresh, and a reload opens the newest chat', async ({ page }) => {
    const newChat = page.getByRole('button', { name: 'New chat' })
    await expect(newChat).toBeDisabled()
    await box(page).fill('the first chat')
    await box(page).press('Enter')
    await expect(replies(page).last()).toContainText('The wildcard.')

    await newChat.click()
    await expect(replies(page)).toHaveCount(0)
    await expect(page.getByText('Ask your Co-DM for an NPC')).toBeVisible()
    await box(page).fill('the second chat')
    await box(page).press('Enter')
    await expect(replies(page).last()).toContainText('The wildcard.')
    await expect(box(page)).toBeEnabled() // the reply finished, so it's saved

    await page.reload()

    await expect(page.getByRole('article', { name: 'You' })).toHaveText('the second chat')
  })

  test('the chat is saved on the server, where another device picks it up', async ({ page, request, campaign }) => {
    await box(page).fill('a rumor')
    await box(page).press('Enter')
    await expect(replies(page).last()).toContainText('The wildcard.')
    await expect(box(page)).toBeEnabled() // the reply finished, so it's saved

    const latest = async () =>
      (await request.get(`/api/campaigns/${campaign.id}/conversations/latest`)).json()

    expect((await latest()).messages.map((message: { role: string }) => message.role)).toEqual([
      'user',
      'assistant',
    ])
    // The Prep model titles it a moment later; the fake answers '"About a rumor."'.
    await expect.poll(async () => (await latest()).title).toBe('About a rumor')
  })
})
