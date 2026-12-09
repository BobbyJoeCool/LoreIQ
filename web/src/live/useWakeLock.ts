// Keeps the screen on while the Live screen is open, where the browser allows it
// (Screen Wake Lock API). Browsers only offer it in a secure context (HTTPS or
// this computer), so a phone on plain-HTTP Wi-Fi gets "insecure" (D54).
import { useEffect, useState } from 'react'

export type WakeLockState = 'pending' | 'on' | 'insecure' | 'unsupported' | 'refused'

/**
 * Whether the screen can be kept on here: not without HTTPS (or the Mac itself), nor in a browser
 * without the Wake Lock API.
 */
function initial(): WakeLockState {
  if (!window.isSecureContext) return 'insecure'
  if (!('wakeLock' in navigator)) return 'unsupported'
  return 'pending'
}

/**
 * Keep the screen on while the Live screen is open, where the browser allows it, and say whether it
 * could.
 */
export function useWakeLock(): WakeLockState {
  const [state, setState] = useState<WakeLockState>(initial)

  useEffect(() => {
    if (initial() !== 'pending') return
    let active = true
    let lock: WakeLockSentinel | null = null

    /**
     * Ask for the screen lock while the page is in view. The browser lets go of it whenever the
     * page is hidden, so it's asked for again each time the page comes back.
     */
    async function request() {
      if (document.visibilityState !== 'visible') return
      try {
        const granted = await navigator.wakeLock.request('screen')
        if (!active) {
          void granted.release()
          return
        }
        lock = granted
        // The browser can also take the lock back while the page is in view
        // (low battery, say): then the screen can go dark, so say so. A release
        // while hidden is the usual one, and coming back asks again.
        granted.addEventListener('release', () => {
          if (active && document.visibilityState === 'visible') setState('refused')
        })
        setState('on')
      } catch {
        // Refused: battery saver, say, or the page lost focus first.
        if (active) setState('refused')
      }
    }

    void request()
    document.addEventListener('visibilitychange', request)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', request)
      void lock?.release()
    }
  }, [])

  return state
}

const NOTES: Partial<Record<WakeLockState, string>> = {
  insecure: 'The screen may go dark: browsers only keep it on over HTTPS.',
  unsupported: "The screen may go dark: this browser can't keep it on.",
  refused: "The screen may go dark: the browser wouldn't keep it on (battery saver may be on).",
}

/** What to tell the DM when the screen can't be kept on; null when it's on (or asking). */
export const wakeLockNote = (state: WakeLockState) => NOTES[state] ?? null
