// Unit tests for folderName and samePath.
import { describe, expect, it } from 'vitest'
import { folderName, obsidianLink, samePath } from './vaultPaths'

describe('folderName', () => {
  it('is the last part of the path', () => {
    expect(folderName('/Users/bob/Documents/Zaonus')).toBe('Zaonus')
    expect(folderName('/Users/bob/Documents/Zaonus/')).toBe('Zaonus')
    expect(folderName('/')).toBe('/')
  })
})

describe('samePath', () => {
  it('ignores spaces around the path and a trailing slash', () => {
    expect(samePath(' /v/Zaonus/ ', '/v/Zaonus')).toBe(true)
    expect(samePath('/v/Zaonus', '/v/Other')).toBe(false)
  })
})

describe('obsidianLink', () => {
  it('opens the note by its absolute path, encoded', () => {
    expect(obsidianLink('/v/My Vault/', 'People/Ælfric & Co.md')).toBe(
      'obsidian://open?path=' + encodeURIComponent('/v/My Vault/People/Ælfric & Co.md'),
    )
  })
})
