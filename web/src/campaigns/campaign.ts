// Small campaign helpers shared by the screens.
import type { Campaign } from '../api/client'

// The API's limits (decision D39), so the form stops typing where the API would refuse.
export const MAX_CAMPAIGN_NAME = 100
export const MAX_CAMPAIGN_DESCRIPTION = 2000

/** The id in /campaigns/:campaignId, or null when it isn't a positive whole number. */
export function parseCampaignId(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

export function loreCount(count: number): string {
  return count === 1 ? '1 lore entry' : `${count} lore entries`
}

/** The delete dialog's warning: what goes, and that it can't be undone (D36). */
export function deleteWarning(campaign: Campaign): string {
  const what =
    campaign.lore_count > 0
      ? `"${campaign.name}" and its ${loreCount(campaign.lore_count)}`
      : `"${campaign.name}"`
  return `Delete ${what}? This can't be undone.`
}
