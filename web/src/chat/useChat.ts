// Conversation state for the chat screen. The conversation lives only in this
// page: reloading starts fresh (decision D7). Saving chats waits for campaigns.
import { useCallback, useEffect, useReducer, useRef } from 'react'
import { ChatError, isAbort, streamChat, type ChatErrorCode, type ChatMessage } from '../api/client'

export const MAX_MESSAGE_LENGTH = 4000

export type TurnState = 'streaming' | 'done' | 'stopped' | 'failed'

export type Turn = {
  id: number
  role: 'user' | 'assistant'
  content: string
  state: TurnState
}

export type ChatProblem = { code: ChatErrorCode; message: string; partway: boolean }

type State = {
  turns: Turn[]
  draft: string
  streaming: boolean
  problem: ChatProblem | null
}

type Action =
  | { type: 'draft'; text: string }
  | { type: 'start'; text: string; userId: number; replyId: number }
  | { type: 'token'; id: number; text: string }
  | { type: 'finish'; id: number; state: TurnState }
  | { type: 'remove'; ids: number[] }
  | { type: 'problem'; problem: ChatProblem | null }
  | { type: 'idle' }

const initialState: State = { turns: [], draft: '', streaming: false, problem: null }

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'draft':
      return { ...state, draft: action.text }
    case 'start':
      return {
        ...state,
        draft: '',
        streaming: true,
        problem: null,
        turns: [
          ...state.turns,
          { id: action.userId, role: 'user', content: action.text, state: 'done' },
          { id: action.replyId, role: 'assistant', content: '', state: 'streaming' },
        ],
      }
    case 'token':
      return {
        ...state,
        turns: state.turns.map((turn) =>
          turn.id === action.id ? { ...turn, content: turn.content + action.text } : turn,
        ),
      }
    case 'finish':
      return {
        ...state,
        turns: state.turns.map((turn) =>
          turn.id === action.id ? { ...turn, state: action.state } : turn,
        ),
      }
    case 'remove':
      return { ...state, turns: state.turns.filter((turn) => !action.ids.includes(turn.id)) }
    case 'problem':
      return { ...state, problem: action.problem }
    case 'idle':
      return { ...state, streaming: false }
  }
}

/** What goes to the API: every turn with text, in order, then the new message. */
function history(turns: Turn[], text: string): ChatMessage[] {
  return [
    ...turns
      .filter((turn) => turn.content.trim() && turn.state !== 'failed')
      .map(({ role, content }) => ({ role, content })),
    { role: 'user', content: text },
  ]
}

export function useChat({ onFailure }: { onFailure?: () => void } = {}) {
  const [state, dispatch] = useReducer(reducer, initialState)
  const controller = useRef<AbortController | null>(null)
  const nextId = useRef(1)

  const setDraft = useCallback((text: string) => dispatch({ type: 'draft', text }), [])

  // Leaving the screen (another campaign, another page) cancels a reply still
  // streaming, which stops Ollama generating text nobody will see.
  useEffect(() => () => controller.current?.abort(), [])

  const send = useCallback(async () => {
    const text = state.draft
    if (!text.trim() || state.streaming) return

    const userId = nextId.current++
    const replyId = nextId.current++
    const abort = new AbortController()
    controller.current = abort
    dispatch({ type: 'start', text, userId, replyId })

    let received = ''
    try {
      for await (const event of streamChat(history(state.turns, text), abort.signal)) {
        if (event.type === 'token') {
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
  }, [state.draft, state.streaming, state.turns, onFailure])

  const stop = useCallback(() => controller.current?.abort(), [])
  const clearProblem = useCallback(() => dispatch({ type: 'problem', problem: null }), [])

  return { ...state, setDraft, send, stop, clearProblem }
}
