// A conversation's state and how actions change it. Shared by useChat and the
// store that keeps every campaign's conversation.
import type { ChatErrorCode, Source } from '../api/client'

export type TurnState = 'streaming' | 'done' | 'stopped' | 'failed'

/** The campaign lore a reply was given, and why vector search was left out. */
export type TurnSources = { entries: Source[]; searchNote: string | null }

export type Turn = {
  id: number
  role: 'user' | 'assistant'
  content: string
  state: TurnState
  sources?: TurnSources
}

export type ChatProblem = { code: ChatErrorCode; message: string; partway: boolean }

export type State = {
  turns: Turn[]
  draft: string
  streaming: boolean
  problem: ChatProblem | null
  /** Send the draft as soon as the chat screen shows it (Expand on a Live card). */
  sendWhenShown: boolean
}

export type Action =
  | { type: 'draft'; text: string }
  | { type: 'start'; text: string; userId: number; replyId: number }
  | { type: 'sources'; id: number; sources: TurnSources }
  | { type: 'token'; id: number; text: string }
  | { type: 'finish'; id: number; state: TurnState }
  | { type: 'remove'; ids: number[] }
  | { type: 'problem'; problem: ChatProblem | null }
  | { type: 'idle' }
  | { type: 'seed'; turns: Turn[]; draft: string }
  | { type: 'sending' }

export const initialState: State = {
  turns: [],
  draft: '',
  streaming: false,
  problem: null,
  sendWhenShown: false,
}

export function reducer(state: State, action: Action): State {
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
    case 'sources':
      return {
        ...state,
        turns: state.turns.map((turn) =>
          turn.id === action.id ? { ...turn, sources: action.sources } : turn,
        ),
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
    case 'seed':
      // A new conversation: these turns, then the draft, sent when the chat opens.
      return { ...initialState, turns: action.turns, draft: action.draft, sendWhenShown: true }
    case 'sending':
      return { ...state, sendWhenShown: false }
  }
}
