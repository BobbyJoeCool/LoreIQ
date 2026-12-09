// Unit tests for parseCampaignId and loreCount.
import { describe, expect, it } from 'vitest'
import { loreCount, parseCampaignId } from './campaign'

describe('parseCampaignId', () => {
  it.each([
    ['1', 1],
    ['42', 42],
  ])('reads %s as %i', (value, id) => {
    expect(parseCampaignId(value)).toBe(id)
  })

  it.each([undefined, '', '0', '-3', '1.5', '1e3', 'abc', ' 1', '99999999999999999999'])(
    'rejects %s',
    (value) => {
      expect(parseCampaignId(value)).toBeNull()
    },
  )
})

describe('loreCount', () => {
  it.each([
    [0, '0 lore entries'],
    [1, '1 lore entry'],
    [12, '12 lore entries'],
  ])('%i → %s', (count, text) => {
    expect(loreCount(count)).toBe(text)
  })
})
