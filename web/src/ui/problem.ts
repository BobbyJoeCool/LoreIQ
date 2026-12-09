// The banner for a screen whose data couldn't load. "Can't reach the server" uses
// Phase 1's exact wording, so the same problem reads the same everywhere.
import { ApiUnreachableError } from '../api/client'
import type { Banner } from '../chat/bannerMessage'

export const UNREACHABLE_TEXT = "Can't reach the LoreIQ server. Make sure it's running, then press Retry."

/** The banner for data that didn't load: the server is unreachable, or what went wrong, with Retry. */
export function problemBanner(error: unknown): Banner {
  if (error instanceof ApiUnreachableError) {
    return { kind: 'api-unreachable', text: UNREACHABLE_TEXT }
  }
  const message = error instanceof Error ? error.message : String(error)
  return {
    kind: 'other',
    text: `Something went wrong: ${message.trim().replace(/[.!]+$/, '')}. Press Retry to try again.`,
  }
}
