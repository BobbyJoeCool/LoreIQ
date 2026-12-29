// One campaign's conversation in the chat panel: its turns, the draft, and what sending, Stop and
// New chat do. The server saves every conversation, so the panel continues the campaign's latest
// chat and each message names the conversation it continues. No Obsidian API here; ChatView draws
// it. Message text is never written to the console.

import {
  type Answer,
  ChatError,
  type ChatErrorCode,
  type ChatEvent,
  type Conversation,
  isAbort,
  type Source,
} from './api'

export const MAX_MESSAGE_LENGTH = 4000

export type TurnState = 'streaming' | 'done' | 'stopped' | 'failed'

export interface TurnSources {
  entries: Source[]
  searchNote: string | null
  /** Who wrote the reply; null in replies saved before v1.2. */
  answer: Answer | null
}

export interface Turn {
  id: number
  role: 'user' | 'assistant'
  content: string
  state: TurnState
  sources?: TurnSources
}

export interface ChatProblem {
  code: ChatErrorCode
  message: string
  partway: boolean
}

/** Starts a reply: the conversation (null for a new one), the message, and Stop's signal. */
export type OpenReply = (
  conversationId: number | null,
  message: string,
  signal: AbortSignal,
) => AsyncGenerator<ChatEvent, void, undefined>

export type LoadLatest = () => Promise<Conversation | null>

/** A saved conversation's messages as turns; a quick button's or Prep action's turn by its label. */
export function savedTurns(conversation: Conversation, nextId: () => number): Turn[] {
  return conversation.messages.map((message) => ({
    id: nextId(),
    role: message.role,
    content: message.label ?? message.content,
    state: message.state ?? 'done',
    ...(message.sources && {
      sources: {
        entries: message.sources.entries,
        searchNote: message.sources.search_note ?? null,
        answer: message.sources.answer ?? null,
      },
    }),
  }))
}

export class ChatSession {
  conversationId: number | null = null
  /** False until the campaign's latest saved chat has been asked for. */
  loaded = false
  turns: Turn[] = []
  draft = ''
  streaming = false
  problem: ChatProblem | null = null

  private ids = 0
  private controller: AbortController | null = null
  private readonly listeners = new Set<() => void>()
  private readonly openReply: OpenReply
  private readonly loadLatest: LoadLatest
  private readonly onFailure: () => void

  constructor(openReply: OpenReply, loadLatest: LoadLatest, onFailure: () => void = () => {}) {
    this.openReply = openReply
    this.loadLatest = loadLatest
    this.onFailure = onFailure
  }

  /** Call `listener` after every change; returns a function that stops it. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(): void {
    for (const listener of this.listeners) listener()
  }

  private nextId = (): number => ++this.ids

  /** Pick up the campaign's latest saved chat, once. Anything sent meanwhile wins. */
  async load(): Promise<void> {
    if (this.loaded) return
    try {
      const found = await this.loadLatest()
      if (this.loaded || this.turns.length) return
      this.conversationId = found?.id ?? null
      this.turns = found ? savedTurns(found, this.nextId) : []
    } catch (error) {
      if (this.loaded) return
      const message = error instanceof Error ? error.message : String(error)
      this.problem = { code: 'history_unavailable', message, partway: false }
    }
    this.loaded = true
    this.changed()
  }

  /** Keep what's typed in the message box. */
  setDraft(text: string): void {
    this.draft = text
  }

  /** Whether Send would do anything now. */
  canSend(): boolean {
    const text = this.draft.trim()
    return this.loaded && !this.streaming && text.length > 0 && this.draft.length <= MAX_MESSAGE_LENGTH
  }

  /**
   * Send the draft and stream the reply. If nothing of the reply arrives (Stop, or a failure),
   * the message comes off the panel and goes back in the box, as the server saved nothing either.
   */
  async send(): Promise<void> {
    if (!this.canSend()) return
    const text = this.draft
    const startsNew = this.conversationId === null
    const user: Turn = { id: this.nextId(), role: 'user', content: text, state: 'done' }
    const reply: Turn = { id: this.nextId(), role: 'assistant', content: '', state: 'streaming' }
    const abort = new AbortController()
    this.controller = abort
    this.draft = ''
    this.streaming = true
    this.problem = null
    this.turns = [...this.turns, user, reply]
    this.changed()

    let received = ''
    /** Take the message back off the panel, into the box, ahead of anything typed meanwhile. */
    const putBack = () => {
      this.turns = this.turns.filter((turn) => turn !== user && turn !== reply)
      this.draft = this.draft.trim() ? `${text}\n${this.draft}` : text
      if (startsNew) this.conversationId = null
    }
    try {
      for await (const event of this.openReply(this.conversationId, text, abort.signal)) {
        if (event.type === 'conversation') {
          this.conversationId = event.id
        } else if (event.type === 'sources') {
          reply.sources = {
            entries: event.entries,
            searchNote: event.search_note ?? null,
            answer: event.answer ?? null,
          }
        } else if (event.type === 'token') {
          received += event.text
          reply.content += event.text
        } else if (event.type === 'done') {
          reply.state = 'done'
        } else {
          reply.state = 'failed'
          this.problem = { code: event.code, message: event.message, partway: true }
          this.onFailure()
        }
        this.changed()
      }
    } catch (error) {
      if (isAbort(error)) {
        if (received) reply.state = 'stopped'
        else putBack()
      } else {
        const problem: ChatProblem =
          error instanceof ChatError
            ? { code: error.code, message: error.message, partway: Boolean(received) }
            : { code: 'api_error', message: String(error), partway: Boolean(received) }
        if (received) reply.state = 'failed'
        else putBack()
        this.problem = problem
        this.onFailure()
      }
    } finally {
      this.controller = null
      this.streaming = false
      this.changed()
    }
  }

  /** Stop the reply streaming in; what arrived stays, marked stopped. */
  stop(): void {
    this.controller?.abort()
  }

  /** Start a fresh conversation; the one before stays in LoreIQ's History. */
  newChat(): void {
    if (this.streaming) return
    this.conversationId = null
    this.turns = []
    this.draft = ''
    this.problem = null
    this.loaded = true
    this.changed()
  }

  /** Stop any reply and forget the listeners (the panel closed or the campaign changed). */
  dispose(): void {
    this.controller?.abort()
    this.listeners.clear()
  }
}
