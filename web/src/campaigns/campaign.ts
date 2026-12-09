// Small campaign helpers shared by the screens.
import type { Campaign } from '../api/client'
import { parseId } from '../ui/parseId'

// The API's limits (decision D39), so the form stops typing where the API would refuse.
export const MAX_CAMPAIGN_NAME = 60
export const MAX_CAMPAIGN_DESCRIPTION = 2000

/** The id in /campaigns/:campaignId, or null when it isn't a positive whole number. */
export const parseCampaignId = parseId

/** "1 lore entry" or "n lore entries". */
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
