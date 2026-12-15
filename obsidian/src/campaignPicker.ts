// Picking the campaign for this vault when several use it.

import { type App, SuggestModal } from 'obsidian'
import type { CampaignRef } from './connection'

/** A list of the campaigns that use this vault; choosing one calls `onChoose`. */
export class CampaignPicker extends SuggestModal<CampaignRef> {
  private readonly campaigns: CampaignRef[]
  private readonly onChoose: (campaign: CampaignRef) => void

  constructor(app: App, campaigns: CampaignRef[], onChoose: (campaign: CampaignRef) => void) {
    super(app)
    this.campaigns = campaigns
    this.onChoose = onChoose
    this.setPlaceholder('Which campaign is this vault?')
  }

  /** The campaigns whose name contains what's typed, ignoring case. */
  getSuggestions(query: string): CampaignRef[] {
    return filterCampaigns(this.campaigns, query)
  }

  /** One campaign in the list: its name. */
  renderSuggestion(campaign: CampaignRef, el: HTMLElement): void {
    el.setText(campaign.name)
  }

  /** Use the campaign picked. */
  onChooseSuggestion(campaign: CampaignRef): void {
    this.onChoose(campaign)
  }
}

/** The campaigns whose name contains `query`, ignoring case and surrounding spaces. */
export function filterCampaigns(campaigns: CampaignRef[], query: string): CampaignRef[] {
  const wanted = query.trim().toLowerCase()
  return campaigns.filter((c) => c.name.toLowerCase().includes(wanted))
}
