// The steps of Suggest an edit, apart from how they're drawn: the DM says what to change, the
// proposal is written (Stop goes back), then the DM ticks the changes to keep and accepts or
// rejects. A failure goes back to the question with what went wrong.

import { tellFallback } from '../chat/answer'
import { isAbort } from '../chat/api'
import type { ChatEvent } from '../chat/api'
import { ChatError } from '../chat/api'
import { problemText } from '../chat/messages'
import type { ApplyResult } from './apply'
import { collectProposal, type EditTarget, type Proposal } from './proposal'

export const MAX_REQUEST = 500

export type EditStage =
  | { stage: 'ask'; message: string | null }
  | { stage: 'writing' }
  | { stage: 'review'; proposal: Proposal; keep: boolean[] }
  | { stage: 'closed' }

export interface FlowDeps {
  open(request: string, signal: AbortSignal): AsyncIterable<ChatEvent>
  apply(proposal: Proposal, keep: boolean[]): Promise<ApplyResult>
  notice(message: string): void
  /** A failed request may mean LoreIQ or Ollama went away: check, so the status bar says so. */
  onFailure(): void
  /** Whether the DM may ask with nothing typed (filling out a template needs no request). */
  requestOptional?: boolean
}

export class EditFlow {
  state: EditStage = { stage: 'ask', message: null }
  /** What the DM asked for, kept so they can sharpen it after Stop or a failure. */
  request = ''
  private readonly target: EditTarget
  private readonly deps: FlowDeps
  private abort: AbortController | null = null
  private readonly listeners = new Set<() => void>()

  constructor(target: EditTarget, deps: FlowDeps) {
    this.target = target
    this.deps = deps
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(state: EditStage): void {
    this.state = state
    for (const listener of this.listeners) listener()
  }

  /** Ask for a proposal. A too-long request does nothing, and so does an empty one unless the
   * request is optional. */
  async submit(request: string): Promise<void> {
    const text = request.trim()
    if (this.state.stage !== 'ask' || text.length > MAX_REQUEST) return
    if (!text && !this.deps.requestOptional) return
    this.request = request
    const abort = new AbortController()
    this.abort = abort
    this.set({ stage: 'writing' })
    try {
      const events = tellFallback(this.deps.open(text, abort.signal), this.deps.notice)
      const proposal = await collectProposal(events, this.target)
      if (!this.writing()) return
      if (proposal.diff.changes.length === 0) {
        this.set({ stage: 'ask', message: 'The Co-DM proposed no changes. Ask again with a sharper request.' })
        return
      }
      this.set({ stage: 'review', proposal, keep: proposal.diff.changes.map(() => true) })
    } catch (error) {
      if (!this.writing()) return
      if (isAbort(error)) {
        this.set({ stage: 'ask', message: 'Stopped. Change the request or ask again.' })
        return
      }
      const problem =
        error instanceof ChatError
          ? { code: error.code, message: error.message, partway: false }
          : { code: 'api_error' as const, message: String(error), partway: false }
      this.set({ stage: 'ask', message: problemText(problem) })
      this.deps.onFailure()
    } finally {
      if (this.abort === abort) this.abort = null
    }
  }

  /** Whether a proposal is still being written (not stopped or closed meanwhile). */
  private writing(): boolean {
    return this.state.stage === 'writing'
  }

  /** Stop the proposal being written; back to the question. */
  stop(): void {
    this.abort?.abort()
  }

  /** Tick or untick a change. */
  toggle(index: number, kept: boolean): void {
    if (this.state.stage !== 'review') return
    const keep = [...this.state.keep]
    keep[index] = kept
    this.set({ ...this.state, keep })
  }

  /** Make the ticked changes, unless the note changed meanwhile. */
  async accept(): Promise<void> {
    if (this.state.stage !== 'review') return
    const { proposal, keep } = this.state
    const kept = keep.filter(Boolean).length
    if (kept === 0) return
    const result = await this.deps.apply(proposal, keep)
    if (result === 'stale') {
      this.deps.notice('The note changed after you asked, so nothing was changed. Ask again.')
    } else {
      const total = keep.length
      this.deps.notice(kept === total ? `Made the ${plural(total, 'change')}.` : `Made ${kept} of ${total} changes.`)
    }
    this.set({ stage: 'closed' })
  }

  /** Leave the note as it is. */
  reject(): void {
    this.close()
  }

  /** The modal closed: stop anything still being written. */
  close(): void {
    this.abort?.abort()
    if (this.state.stage !== 'closed') this.set({ stage: 'closed' })
  }
}

function plural(count: number, noun: string): string {
  return count === 1 ? `${noun}` : `${count} ${noun}s`
}
