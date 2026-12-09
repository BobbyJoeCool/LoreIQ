// A quick-button tap in one campaign: streams the reply into a card shown above
// the feed until the server has saved it, then the feed shows the saved card.
// One tap at a time; Stop (or leaving the screen) aborts, and the server saves
// what arrived as a stopped card.
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ChatError, isAbort, streamQuick, type LiveCardPage } from '../api/client'
import { liveKeys } from '../api/queries'
import type { ChatProblem, TurnSources } from '../chat/chatState'

export type StreamingCard = {
  button: string
  input: string
  reply: string
  sources: TurnSources | null
  stopped: boolean
}

/** How long to look for a stopped reply's card: the server saves it once it sees
 *  the connection drop, a moment after Stop. */
export const STOPPED_WAIT_MS = 3000
const STOPPED_POLL_MS = 250

type Pages = { pages: LiveCardPage[] }

/**
 * A Live tap: the card streaming in, then saved into the feed. Keeps the failure for the problem
 * box, and stops the reply on leaving the screen.
 */
export function useQuickReply(campaignId: number, { onFailure }: { onFailure?: () => void } = {}) {
  const queryClient = useQueryClient()
  const [card, setCard] = useState<StreamingCard | null>(null)
  const [problem, setProblem] = useState<ChatProblem | null>(null)
  const controller = useRef<AbortController | null>(null)
  const key = liveKeys.cards(campaignId)

  useEffect(() => () => controller.current?.abort(), [])

  /** The id of the newest card in the cached feed (0 when there's none). */
  const newest = useCallback(
    () => queryClient.getQueryData<Pages>(key)?.pages[0]?.cards[0]?.id ?? 0,
    [queryClient, key],
  )

  /** Refetch the feed until a card newer than `before` is in it, or time runs out. */
  const awaitCard = useCallback(
    async (before: number) => {
      const deadline = Date.now() + STOPPED_WAIT_MS
      do {
        await queryClient.invalidateQueries({ queryKey: key })
        if (newest() > before) return
        await new Promise((resolve) => setTimeout(resolve, STOPPED_POLL_MS))
      } while (Date.now() < deadline)
    },
    [queryClient, key, newest],
  )

  /**
   * Tap a button with its context: stream the reply into a card, then reload the feed so the saved
   * card replaces it. A stop keeps what arrived; a failure saves nothing.
   */
  const tap = useCallback(
    async (button: string, input: string) => {
      if (controller.current) return
      const abort = new AbortController()
      controller.current = abort
      const before = newest()
      setProblem(null)
      setCard({ button, input, reply: '', sources: null, stopped: false })
      let received = false
      let saved = false
      try {
        for await (const event of streamQuick(campaignId, button, input, abort.signal)) {
          if (event.type === 'sources') {
            const sources = { entries: event.entries, searchNote: event.search_note ?? null }
            setCard((current) => current && { ...current, sources })
          } else if (event.type === 'token') {
            received = true
            setCard((current) => current && { ...current, reply: current.reply + event.text })
          } else if (event.type === 'done') {
            saved = true
          } else if (event.type === 'error') {
            setProblem({ code: event.code, message: event.message, partway: true })
            onFailure?.()
          }
        }
      } catch (error) {
        if (isAbort(error)) {
          if (received) {
            setCard((current) => current && { ...current, stopped: true })
            saved = true
          }
        } else {
          setProblem(
            error instanceof ChatError
              ? { code: error.code, message: error.message, partway: received }
              : { code: 'api_error', message: String(error), partway: received },
          )
          onFailure?.()
        }
      } finally {
        // Busy until the saved card is in the feed, so the next tap waits for it.
        if (saved) await awaitCard(before)
        setCard(null)
        controller.current = null
      }
    },
    [campaignId, newest, awaitCard, onFailure],
  )

  /** Stop the reply streaming in. */
  const stop = useCallback(() => controller.current?.abort(), [])
  /** Clear the last failure. */
  const clearProblem = useCallback(() => setProblem(null), [])

  return {
    card,
    /** A tap is under way: buttons wait until its card is saved. */
    busy: card !== null,
    /** The reply is still arriving: Stop applies. */
    streaming: card !== null && !card.stopped,
    problem,
    tap,
    stop,
    clearProblem,
  }
}
