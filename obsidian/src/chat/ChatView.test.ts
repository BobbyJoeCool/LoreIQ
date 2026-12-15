import { describe, expect, it } from 'vitest'
import type { Connection } from '../connection'
import { chatCampaign } from './ChatView'

const zaonus = { id: 3, name: 'Zaonus' }

describe('chatCampaign', () => {
  it('chats in the campaign when ready, or when only Ollama is off', () => {
    expect(chatCampaign({ kind: 'ready', message: '', campaign: zaonus, campaigns: [zaonus], warning: null })).toBe(zaonus)
    expect(chatCampaign({ kind: 'ollama-off', message: '', campaign: zaonus })).toBe(zaonus)
  })

  it.each<[Connection | null]>([
    [null],
    [{ kind: 'ollama-off', message: '', campaign: null }],
    [{ kind: 'not-running', message: '' }],
    [{ kind: 'no-campaign', message: '' }],
    [{ kind: 'choose', message: '', campaigns: [zaonus] }],
    [{ kind: 'error', message: '' }],
  ])('has no campaign for %j', (connection) => {
    expect(chatCampaign(connection)).toBeNull()
  })
})
