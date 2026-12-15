// The plugin's settings: where the LoreIQ server is, the campaign, and whether chat uses the open note.

export interface LoreIQSettings {
  /** The LoreIQ server's address, without a trailing slash. */
  serverUrl: string
  /**
   * The campaign the DM picked when several use this vault. Settings live in the vault's own
   * .obsidian folder, so each vault remembers its own.
   */
  campaignId: number | null
  /** Send the open note with each chat message, so the Co-DM ranks it first. On by default. */
  useOpenNote: boolean
}

export const DEFAULT_SERVER_URL = 'http://127.0.0.1:8000'

export const DEFAULT_SETTINGS: LoreIQSettings = {
  serverUrl: DEFAULT_SERVER_URL,
  campaignId: null,
  useOpenNote: true,
}

export type ServerUrlCheck = { ok: true; url: string } | { ok: false; message: string }

/**
 * Check a server address typed into the settings, and tidy it: trimmed, no trailing slash.
 * Only an http(s) address with no path, query or fragment is a server address.
 */
export function normalizeServerUrl(input: string): ServerUrlCheck {
  const text = input.trim()
  if (!text) return { ok: false, message: "Enter the LoreIQ server's address." }
  // "127.0.0.1:8000" and "localhost" are the usual slips: say what's missing.
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    return { ok: false, message: 'The address must start with http:// or https://.' }
  }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { ok: false, message: 'Enter a full address, like http://127.0.0.1:8000.' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, message: 'The address must start with http:// or https://.' }
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    return { ok: false, message: 'Enter only the server, like http://127.0.0.1:8000, with no path.' }
  }
  return { ok: true, url: url.origin }
}

/** Settings from Obsidian's saved data. Anything missing or unusable falls back to the default. */
export function settingsFromData(data: unknown): LoreIQSettings {
  const saved = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
  const check = typeof saved.serverUrl === 'string' ? normalizeServerUrl(saved.serverUrl) : null
  const campaignId =
    typeof saved.campaignId === 'number' && Number.isInteger(saved.campaignId) && saved.campaignId > 0
      ? saved.campaignId
      : null
  const useOpenNote = typeof saved.useOpenNote === 'boolean' ? saved.useOpenNote : true
  return { serverUrl: check?.ok ? check.url : DEFAULT_SERVER_URL, campaignId, useOpenNote }
}
