// Tests share one database and run in parallel (desktop and mobile at once), so
// each names its campaigns uniquely and deletes them when it ends.
import { test as base, type APIRequestContext } from '@playwright/test'

export { expect, type Page } from '@playwright/test'

export type Campaign = { id: number; name: string; description: string; lore_count: number }

/** Create a campaign through the API, failing the test if it isn't created. */
export async function createCampaign(
  request: APIRequestContext,
  name: string,
  description = '',
): Promise<Campaign> {
  const response = await request.post('/api/campaigns', { data: { name, description } })
  if (response.status() !== 201) throw new Error(`creating ${name}: HTTP ${response.status()}`)
  return response.json()
}

type Fixtures = {
  /** A name no other test uses. Any campaign with one is deleted after the test. */
  uniqueName: (label: string) => string
  /** A campaign made through the API, ready to open. */
  campaign: Campaign
}

export const test = base.extend<Fixtures>({
  uniqueName: async ({ request }, provide, testInfo) => {
    const names = new Set<string>()
    const run = `${testInfo.project.name}-${testInfo.workerIndex}-${Date.now().toString(36)}`
    await provide((label) => {
      const name = `${label} ${run}-${names.size}`
      names.add(name.toLowerCase())
      return name
    })
    const campaigns: Campaign[] = await (await request.get('/api/campaigns')).json()
    for (const campaign of campaigns) {
      if (names.has(campaign.name.toLowerCase())) {
        await request.delete(`/api/campaigns/${campaign.id}`)
      }
    }
  },
  campaign: async ({ request, uniqueName }, provide) => {
    await provide(await createCampaign(request, uniqueName('Campaign')))
  },
})
