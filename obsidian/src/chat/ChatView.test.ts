import { describe, expect, it } from 'vitest'
import type { Connection } from '../connection'
import { chatCampaign, nextSession } from './ChatView'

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

describe('nextSession', () => {
  const server = 'http://127.0.0.1:8000'
  const current = { serverUrl: server, campaignId: 3 }

  it('opens a session for the first campaign', () => {
    expect(nextSession(null, zaonus, server)).toBe('open')
  })

  it('keeps the session while LoreIQ is away, so its turns and draft survive', () => {
    expect(nextSession(current, null, server)).toBe('keep')
  })

  it('keeps the session when the same campaign comes back on the same server', () => {
    expect(nextSession(current, zaonus, server)).toBe('keep')
  })

  it('starts over for another campaign', () => {
    expect(nextSession(current, { id: 4, name: 'Other' }, server)).toBe('open')
  })

  it('starts over when the server address changes, even if the campaign id matches', () => {
    expect(nextSession(current, zaonus, 'http://192.168.1.20:8000')).toBe('open')
  })
})
