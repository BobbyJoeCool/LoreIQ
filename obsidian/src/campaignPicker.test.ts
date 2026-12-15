import { describe, expect, it } from 'vitest'
import { filterCampaigns } from './campaignPicker'

const campaigns = [
  { id: 3, name: 'Zaonus' },
  { id: 5, name: 'Zaonus (test)' },
  { id: 7, name: 'Vellmark' },
]

describe('filterCampaigns', () => {
  it('lists every campaign for an empty query', () => {
    expect(filterCampaigns(campaigns, '')).toEqual(campaigns)
  })

  it('matches part of a name, ignoring case and spaces around it', () => {
    expect(filterCampaigns(campaigns, '  TEST ').map((c) => c.id)).toEqual([5])
    expect(filterCampaigns(campaigns, 'zao').map((c) => c.id)).toEqual([3, 5])
  })

  it('finds nothing for a name no campaign has', () => {
    expect(filterCampaigns(campaigns, 'Eberron')).toEqual([])
  })
})
