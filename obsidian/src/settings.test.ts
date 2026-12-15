import { describe, expect, it } from 'vitest'
import { DEFAULT_SERVER_URL, normalizeServerUrl, settingsFromData } from './settings'

describe('normalizeServerUrl', () => {
  it('accepts the default address', () => {
    expect(normalizeServerUrl('http://127.0.0.1:8000')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:8000',
    })
  })

  it('trims spaces and drops a trailing slash', () => {
    expect(normalizeServerUrl('  http://localhost:8000/  ')).toEqual({
      ok: true,
      url: 'http://localhost:8000',
    })
  })

  it('accepts https', () => {
    expect(normalizeServerUrl('https://192.168.1.20:8000')).toMatchObject({ ok: true })
  })

  it.each([
    ['', "Enter the LoreIQ server's address."],
    ['   ', "Enter the LoreIQ server's address."],
    ['127.0.0.1:8000', 'The address must start with http:// or https://.'],
    ['localhost', 'The address must start with http:// or https://.'],
    ['http://', 'Enter a full address, like http://127.0.0.1:8000.'],
    ['ftp://127.0.0.1', 'The address must start with http:// or https://.'],
    ['http://127.0.0.1:8000/api', 'Enter only the server, like http://127.0.0.1:8000, with no path.'],
    ['http://127.0.0.1:8000/?a=1', 'Enter only the server, like http://127.0.0.1:8000, with no path.'],
    ['http://127.0.0.1:8000/#x', 'Enter only the server, like http://127.0.0.1:8000, with no path.'],
  ])('rejects %j', (input, message) => {
    expect(normalizeServerUrl(input)).toEqual({ ok: false, message })
  })
})

describe('settingsFromData', () => {
  it('uses the default when nothing is saved', () => {
    expect(settingsFromData(null)).toEqual({ serverUrl: DEFAULT_SERVER_URL, campaignId: null, useOpenNote: true })
  })

  it('keeps a saved address', () => {
    expect(settingsFromData({ serverUrl: 'http://localhost:9000/', campaignId: 7 })).toEqual({
      serverUrl: 'http://localhost:9000',
      campaignId: 7,
      useOpenNote: true,
    })
  })

  it.each([[{ serverUrl: 42 }], [{ serverUrl: 'not a url' }], ['a string'], [{}]])(
    'falls back to the default for %j',
    (data) => {
      expect(settingsFromData(data)).toEqual({ serverUrl: DEFAULT_SERVER_URL, campaignId: null, useOpenNote: true })
    },
  )

  it.each([[0], [-3], [1.5], ['7'], [null]])('forgets an unusable campaign id %j', (campaignId) => {
    expect(settingsFromData({ campaignId }).campaignId).toBeNull()
  })

  it('remembers the open note turned off', () => {
    expect(settingsFromData({ useOpenNote: false }).useOpenNote).toBe(false)
  })

  it.each([[undefined], ['no'], [0]])('uses the open note when the saved value is %j', (useOpenNote) => {
    expect(settingsFromData({ useOpenNote }).useOpenNote).toBe(true)
  })
})
