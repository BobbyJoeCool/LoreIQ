// The API's report on Ollama, checked on load, on Retry, and after a failed chat.
import { useCallback, useEffect, useRef, useState } from 'react'
import { getStatus, isAbort, type Status } from '../api/client'

export type StatusState = {
  status: Status | null
  /** False when the LoreIQ server itself didn't answer. */
  apiReachable: boolean
  checking: boolean
}

/**
 * The API's report on Ollama and the models, checked on load; refresh (shown as Checking…) and
 * recheck (quiet) ask again.
 */
export function useStatus() {
  const [state, setState] = useState<StatusState>({
    status: null,
    apiReachable: true,
    checking: true,
  })
  const current = useRef<AbortController | null>(null)

  /**
   * Fetch the report and store it, and give it back (null when the server didn't answer, undefined
   * when a newer check replaced this one). Doesn't touch checking itself, so the first check on
   * load (already checking) sets state only when it ends.
   */
  const load = useCallback(async (): Promise<Status | null | undefined> => {
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    try {
      const status = await getStatus(controller.signal)
      setState({ status, apiReachable: true, checking: false })
      return status
    } catch (error) {
      if (isAbort(error)) return undefined
      setState({ status: null, apiReachable: false, checking: false })
      return null
    }
  }, [])

  /** Check again, showing Checking… until it answers. */
  const refresh = useCallback(async () => {
    setState((previous) => ({ ...previous, checking: true }))
    await load()
  }, [load])

  useEffect(() => {
    // load() sets state only after the fetch resolves, not synchronously in the effect.
    // oxlint-disable-next-line react/set-state-in-effect
    void load()
    return () => current.current?.abort()
  }, [load])

  /** Check again without showing "Checking…": for polling while Ollama is down. */
  const recheck = useCallback(() => load(), [load])

  return { ...state, refresh, recheck }
}
