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
  streamPrepChat,
  streamQuickChat,
  type ChatEvent,
  type Conversation,
  type EarlierTurn,
  type PrepAction,
  type PrepStart,
  type QuickButton,
} from '../api/client'
import type { Action, Turn } from './chatState'
import { conversationKey, useChatStore, type ChatCampaign } from './chatStore'

export type { ChatProblem, Turn, TurnState } from './chatState'

export const MAX_MESSAGE_LENGTH = 4000
/** A quick button's context is one line, as on the Live screen. */
export const MAX_QUICK_CONTEXT = 200

/** A Prep action's input is at most this long, as the server allows. */
export const MAX_ACTION_INPUT = 1000

/** How a Prep action shows as the DM's turn, as the server saves it:
 *  "🎲 Consequences — they burned it", "✨ Generate — Loot: a crypt". */
export function actionLabel(action: PrepAction, start: PrepStart, recapName?: string): string {
  const title = `${action.icon} ${action.label}`.trim()
  const text = (start.input ?? '').replace(/\s+/g, ' ').trim()
  let shown = text
  if (recapName) shown = recapName
  else if (start.choice) shown = text ? `${start.choice}: ${text}` : start.choice
  return shown ? `${title} — ${shown}` : title
}

/** How a tap shows as the DM's turn, as the server saves it: "🧑 NPC — a dwarf smith". */
export function quickLabel(button: QuickButton, context: string): string {
  const title = `${button.icon} ${button.label}`.trim()
  return context.trim() ? `${title} — ${context.trim()}` : title
}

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
    // A quick button's turn shows by its label; the model got the full request.
    content: message.label ?? message.content,
    state: message.state ?? 'done',
    ...(message.sources && {
      sources: {
        entries: message.sources.entries,
        searchNote: message.sources.search_note ?? null,
      },
    }),
  }))
}

/**
 * The campaign's chat: its turns and draft, kept in the chat store so they survive leaving the
 * screen, and the actions that send, tap, run a Prep action, stop or start anew.
 */
export function useChat(campaign: ChatCampaign, { onFailure }: { onFailure?: () => void } = {}) {
  const store = useChatStore()
  const campaignId = campaign.id
  const key = conversationKey(campaign)
  const state = useSyncExternalStore(store.subscribe, () => store.get(key))
  /** Apply an action to this campaign's chat in the store. */
  const dispatch = useCallback((action: Action) => store.dispatch(key, action), [store, key])
  const controller = useRef<AbortController | null>(null)

  /** Keep what's typed in the message box. */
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

  /** Show the DM's turn (`shown`) and stream the reply from `open`. If nothing
   *  arrives, the turn comes off the screen and `putBack` returns to the box. */
  const run = useCallback(
    async (
      shown: string,
      putBack: string,
      startsNew: boolean,
      open: (signal: AbortSignal) => AsyncGenerator<ChatEvent, void, undefined>,
    ) => {
      const userId = store.nextId()
      const replyId = store.nextId()
      const abort = new AbortController()
      controller.current = abort
      dispatch({ type: 'start', text: shown, userId, replyId })

      let received = ''
      try {
        for await (const event of open(abort.signal)) {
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
            dispatch({ type: 'draft', text: putBack })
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
            dispatch({ type: 'draft', text: putBack })
            if (startsNew) dispatch({ type: 'conversation', id: null })
          }
          dispatch({ type: 'problem', problem })
          onFailure?.()
        }
      } finally {
        controller.current = null
        dispatch({ type: 'idle' })
      }
    },
    [onFailure, store, dispatch],
  )

  /** Send the draft as the DM's message (with earlier turns, when it starts a new saved chat). */
  const send = useCallback(async () => {
    const text = state.draft
    if (!text.trim() || state.streaming || !state.loaded) return
    const startsNew = state.conversationId === null
    const earlier = startsNew ? earlierTurns(state.turns) : []
    await run(text, text, startsNew, (signal) =>
      streamChat(campaignId, state.conversationId, text, signal, earlier),
    )
  }, [state.draft, state.streaming, state.loaded, state.conversationId, state.turns, run, campaignId])

  /** Start the empty chat from a quick button, with what's typed as its context. */
  const tap = useCallback(
    async (button: QuickButton) => {
      const context = state.draft
      if (state.streaming || !state.loaded || state.turns.length > 0) return
      if (context.trim().length > MAX_QUICK_CONTEXT) return
      await run(quickLabel(button, context), context, true, (signal) =>
        streamQuickChat(campaignId, button.id, context.trim(), signal),
      )
    },
    [state.draft, state.streaming, state.loaded, state.turns.length, run, campaignId],
  )

  /** Start the empty chat from a Prep action, with the answers to its form. If
   *  the reply never starts, the form's answer goes in the box (which fills the
   *  form when it's opened again), or the draft when the form had no text. */
  const runAction = useCallback(
    async (action: PrepAction, start: PrepStart, recapName?: string) => {
      if (state.streaming || !state.loaded || state.turns.length > 0) return
      const putBack = start.input?.trim() ? start.input : state.draft
      await run(actionLabel(action, start, recapName), putBack, true, (signal) =>
        streamPrepChat(campaignId, start, signal),
      )
    },
    [state.draft, state.streaming, state.loaded, state.turns.length, run, campaignId],
  )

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

  /** Stop the reply streaming in; what arrived stays, marked stopped. */
  const stop = useCallback(() => controller.current?.abort(), [])
  /** Start a fresh conversation; the one before stays in the saved history. */
  const newChat = useCallback(() => {
    if (state.streaming) return
    dispatch({ type: 'new' })
  }, [state.streaming, dispatch])
  /** Clear the chat's last failure. */
  const clearProblem = useCallback(() => dispatch({ type: 'problem', problem: null }), [dispatch])

  return { ...state, setDraft, send, tap, runAction, stop, clearProblem, newChat }
}
