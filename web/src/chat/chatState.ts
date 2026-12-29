// A conversation's state and how actions change it. Shared by useChat and the
// store that keeps every campaign's conversation.
import type { Answer, ChatErrorCode, Source, SourcesEvent } from '../api/client'

export type TurnState = 'streaming' | 'done' | 'stopped' | 'failed'

/** What a reply came from: the campaign lore it was given, why vector search was left out, and who
 *  wrote it (null in replies saved before v1.2). */
export type TurnSources = { entries: Source[]; searchNote: string | null; answer: Answer | null }

/**
 * A reply's sources as the server streams and saves them, as the screens keep them.
 *
 * @param sources - The server's.
 * @returns The same, with null for whatever it left out.
 */
export const turnSources = (
  sources: Pick<SourcesEvent, 'entries' | 'search_note' | 'answer'>,
): TurnSources => ({
  entries: sources.entries,
  searchNote: sources.search_note ?? null,
  answer: sources.answer ?? null,
})

export type Turn = {
  id: number
  role: 'user' | 'assistant'
  content: string
  state: TurnState
  sources?: TurnSources
}

export type ChatProblem = { code: ChatErrorCode; message: string; partway: boolean }

export type State = {
  /** The saved conversation these turns are in; null until the first reply starts it. */
  conversationId: number | null
  /** False until the campaign's latest saved chat has been asked for. */
  loaded: boolean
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
  | { type: 'conversation'; id: number | null }
  | { type: 'load'; conversationId: number | null; turns: Turn[] }
  | { type: 'loadFailed'; problem: ChatProblem }
  | { type: 'new' }

export const initialState: State = {
  conversationId: null,
  loaded: false,
  turns: [],
  draft: '',
  streaming: false,
  problem: null,
  sendWhenShown: false,
}

/**
 * The chat's state after an action: typing, a reply starting, its sources and pieces arriving, and
 * how it ended.
 */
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
      return {
        ...initialState,
        loaded: true,
        turns: action.turns,
        draft: action.draft,
        sendWhenShown: true,
      }
    case 'sending':
      return { ...state, sendWhenShown: false }
    case 'conversation':
      return { ...state, conversationId: action.id }
    case 'load':
      // The saved chat arrives once; anything started meanwhile wins.
      if (state.loaded || state.turns.length) return { ...state, loaded: true }
      return { ...state, loaded: true, conversationId: action.conversationId, turns: action.turns }
    case 'loadFailed':
      return state.loaded ? state : { ...state, loaded: true, problem: action.problem }
    case 'new':
      return { ...initialState, loaded: true }
  }
}
