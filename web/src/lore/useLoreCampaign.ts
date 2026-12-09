// The campaign the lore screens are in, and the paths between them.
import { useOutletContext } from 'react-router'
import type { Campaign } from '../api/client'

/** The campaign the lore screens are in (CampaignLayout provides it). */
export const useLoreCampaign = () => useOutletContext<Campaign>()

/** The path to the campaign's lore list, or to a page under it (an entry, new, edit). */
export const lorePath = (campaignId: number, rest = '') =>
  `/campaigns/${campaignId}/lore${rest ? `/${rest}` : ''}`
