// The chat screen's conversation in one campaign. Turns and draft live in the
// ChatStore, keyed by campaign, so they survive switching away and back (D34).
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { ChatError, isAbort, streamChat, type ChatMessage } from '../api/client'
import type { Action, Turn } from './chatState'
import { conversationKey, useChatStore, type ChatCampaign } from './chatStore'

export type { ChatProblem, Turn, TurnState } from './chatState'

export const MAX_MESSAGE_LENGTH = 4000

/** What goes to the API: every turn with text, in order, then the new message. */
function history(turns: Turn[], text: string): ChatMessage[] {
  return [
    ...turns
      .filter((turn) => turn.content.trim() && turn.state !== 'failed')
      .map(({ role, content }) => ({ role, content })),
    { role: 'user', content: text },
  ]
}

export function useChat(campaign: ChatCampaign, { onFailure }: { onFailure?: () => void } = {}) {
  const store = useChatStore()
  const campaignId = campaign.id
  const key = conversationKey(campaign)
  const state = useSyncExternalStore(store.subscribe, () => store.get(key))
  const dispatch = useCallback((action: Action) => store.dispatch(key, action), [store, key])
  const controller = useRef<AbortController | null>(null)

  const setDraft = useCallback((text: string) => dispatch({ type: 'draft', text }), [dispatch])

  // Leaving the screen (another campaign, another page) stops a reply still
  // streaming, like Stop: what arrived stays in the conversation, marked stopped,
  // and Ollama stops generating text nobody is reading.
  useEffect(() => () => controller.current?.abort(), [])

  const send = useCallback(async () => {
    const text = state.draft
    if (!text.trim() || state.streaming) return

    const userId = store.nextId()
    const replyId = store.nextId()
    const abort = new AbortController()
    controller.current = abort
    dispatch({ type: 'start', text, userId, replyId })

    let received = ''
    try {
      for await (const event of streamChat(campaignId, history(state.turns, text), abort.signal)) {
        if (event.type === 'sources') {
          const sources = { entries: event.entries, searchNote: event.search_note ?? null }
          dispatch({ type: 'sources', id: replyId, sources })
        } else if (event.type === 'token') {
          received += event.text
          dispatch({ type: 'token', id: replyId, text: event.text })
        } else if (event.type === 'done') {
          dispatch({ type: 'finish', id: replyId, state: 'done' })
        } else {
          dispatch({ type: 'finish', id: replyId, state: 'failed' })
          dispatch({
            type: 'problem',
            problem: { code: event.code, message: event.message, partway: true },
          })
          onFailure?.()
        }
      }
    } catch (error) {
      if (isAbort(error)) {
        // Stopped by the DM: keep whatever arrived.
        if (received) dispatch({ type: 'finish', id: replyId, state: 'stopped' })
        else dispatch({ type: 'remove', ids: [replyId] })
      } else {
        const problem =
          error instanceof ChatError
            ? { code: error.code, message: error.message, partway: Boolean(received) }
            : { code: 'api_error' as const, message: String(error), partway: Boolean(received) }
        if (received) {
          dispatch({ type: 'finish', id: replyId, state: 'failed' })
        } else {
          // Nothing arrived: take the message back so the DM can retry it.
          dispatch({ type: 'remove', ids: [userId, replyId] })
          dispatch({ type: 'draft', text })
        }
        dispatch({ type: 'problem', problem })
        onFailure?.()
      }
    } finally {
      controller.current = null
      dispatch({ type: 'idle' })
    }
  }, [state.draft, state.streaming, state.turns, onFailure, store, campaignId, dispatch])

  // A conversation seeded elsewhere (Expand on a Live card) sends its draft once
  // the chat shows it. Deferred a tick, and the flag re-read from the store then:
  // StrictMode mounts, unmounts (aborting any send) and mounts again, and only the
  // last mount's timer survives to send.
  useEffect(() => {
    if (!state.sendWhenShown || state.streaming) return
    const timer = setTimeout(() => {
      if (!store.get(key).sendWhenShown) return
      dispatch({ type: 'sending' })
      void send()
    })
    return () => clearTimeout(timer)
  }, [state.sendWhenShown, state.streaming, store, key, dispatch, send])

  const stop = useCallback(() => controller.current?.abort(), [])
  const clearProblem = useCallback(() => dispatch({ type: 'problem', problem: null }), [dispatch])

  return { ...state, setDraft, send, stop, clearProblem }
}
