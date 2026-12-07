// The chat screen's conversation in one campaign. The server saves every
// conversation (Phase 5): opening the screen loads the campaign's latest chat,
// and each message names the conversation it continues. Turns and draft also
// live in the ChatStore, keyed by campaign, so they survive switching away and
// back (D34).
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import {
  ChatError,
  getLatestConversation,
  isAbort,
  streamChat,
  type Conversation,
  type EarlierTurn,
} from '../api/client'
import type { Action, Turn } from './chatState'
import { conversationKey, useChatStore, type ChatCampaign } from './chatStore'

export type { ChatProblem, Turn, TurnState } from './chatState'

export const MAX_MESSAGE_LENGTH = 4000

/** Turns on screen that a new conversation opens with (Expand seeds them):
 *  every turn with text, failed replies left out, as the model sees them. */
function earlierTurns(turns: Turn[]): EarlierTurn[] {
  return turns
    .filter((turn) => turn.content.trim() && turn.state !== 'failed')
    .map(({ role, content, sources }) => ({
      role,
      content,
      ...(role === 'assistant' && {
        sources: { type: 'sources' as const, entries: sources?.entries ?? [], search_note: sources?.searchNote ?? null },
      }),
    }))
}

/** A saved conversation's messages as turns on the chat screen. */
export function savedTurns(conversation: Conversation, nextId: () => number): Turn[] {
  return conversation.messages.map((message) => ({
    id: nextId(),
    role: message.role,
    content: message.content,
    state: message.state ?? 'done',
    ...(message.sources && {
      sources: {
        entries: message.sources.entries,
        searchNote: message.sources.search_note ?? null,
      },
    }),
  }))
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

  // The first time this campaign's chat opens, pick up its latest saved chat.
  useEffect(() => {
    if (state.loaded) return
    let current = true
    getLatestConversation(campaignId).then(
      (found) => {
        if (!current) return
        dispatch({
          type: 'load',
          conversationId: found?.id ?? null,
          turns: found ? savedTurns(found, store.nextId) : [],
        })
      },
      (error: unknown) => {
        if (!current) return
        const message = error instanceof Error ? error.message : String(error)
        dispatch({
          type: 'loadFailed',
          problem: { code: 'history_unavailable', message, partway: false },
        })
      },
    )
    return () => {
      current = false
    }
  }, [state.loaded, campaignId, dispatch, store])

  const send = useCallback(async () => {
    const text = state.draft
    if (!text.trim() || state.streaming || !state.loaded) return

    const userId = store.nextId()
    const replyId = store.nextId()
    const abort = new AbortController()
    controller.current = abort
    dispatch({ type: 'start', text, userId, replyId })

    let received = ''
    const startsNew = state.conversationId === null
    try {
      const earlier = startsNew ? earlierTurns(state.turns) : []
      const events = streamChat(campaignId, state.conversationId, text, abort.signal, earlier)
      for await (const event of events) {
        if (event.type === 'conversation') {
          dispatch({ type: 'conversation', id: event.id })
        } else if (event.type === 'sources') {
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
        // Stopped by the DM: keep whatever arrived. With nothing yet, the server
        // saved nothing either, so the message goes back in the box (D127).
        if (received) {
          dispatch({ type: 'finish', id: replyId, state: 'stopped' })
        } else {
          dispatch({ type: 'remove', ids: [userId, replyId] })
          dispatch({ type: 'draft', text })
          if (startsNew) dispatch({ type: 'conversation', id: null })
        }
      } else {
        const problem =
          error instanceof ChatError
            ? { code: error.code, message: error.message, partway: Boolean(received) }
            : { code: 'api_error' as const, message: String(error), partway: Boolean(received) }
        if (received) {
          dispatch({ type: 'finish', id: replyId, state: 'failed' })
        } else {
          // Nothing arrived: take the message back so the DM can retry it. A new
          // conversation the server started is gone again, with nothing in it.
          dispatch({ type: 'remove', ids: [userId, replyId] })
          dispatch({ type: 'draft', text })
          if (startsNew) dispatch({ type: 'conversation', id: null })
        }
        dispatch({ type: 'problem', problem })
        onFailure?.()
      }
    } finally {
      controller.current = null
      dispatch({ type: 'idle' })
    }
  }, [
    state.draft,
    state.streaming,
    state.loaded,
    state.conversationId,
    state.turns,
    onFailure,
    store,
    campaignId,
    dispatch,
  ])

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
  /** Start a fresh conversation; the one before stays in the saved history. */
  const newChat = useCallback(() => {
    if (state.streaming) return
    dispatch({ type: 'new' })
  }, [state.streaming, dispatch])
  const clearProblem = useCallback(() => dispatch({ type: 'problem', problem: null }), [dispatch])

  return { ...state, setDraft, send, stop, clearProblem, newChat }
}
