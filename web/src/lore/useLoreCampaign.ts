import { useOutletContext } from 'react-router'
import type { Campaign } from '../api/client'

/** The campaign the lore screens are in (CampaignLayout provides it). */
export const useLoreCampaign = () => useOutletContext<Campaign>()

export const lorePath = (campaignId: number, rest = '') =>
  `/campaigns/${campaignId}/lore${rest ? `/${rest}` : ''}`
