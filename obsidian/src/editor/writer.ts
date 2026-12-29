// Continue here and the quick buttons: each sends a request that starts from a command (nothing
// runs while the DM types) and writes the reply into the note at the cursor as it streams. One
// reply at a time; Stop keeps what arrived. A request that fails puts nothing in the note and says
// why in a notice.

import { tellFallback } from '../chat/answer'
import type { ChatEvent } from '../chat/api'
import { ChatError, isAbort, streamContinue, streamQuick } from '../chat/api'
import { problemText } from '../chat/messages'
import type { ChatProblem } from '../chat/session'
import type { CampaignRef } from '../connection'
import { StreamInsert, type Target } from './streamInsert'
import { blockGap, joinGap, quickInput, textBefore } from './text'

export interface WriterDeps {
  serverUrl(): string
  /** The campaign to ask in, or null when LoreIQ can't answer now. */
  campaign(): CampaignRef | null
  /** Say why LoreIQ can't answer now (and check again). */
  explain(): void
  notice(message: string): void
  /** A failed request may mean LoreIQ or Ollama went away: check, so the status bar says so. */
  onFailure(): void
  fetchFn?: typeof fetch
}

/** A failure's notice. Nothing was put in the note, so it says so when text had started. */
export function writeProblemText(problem: ChatProblem): string {
  if (problem.partway) {
    const reason = problem.message.trim().replace(/[.!]+$/, '')
    return `The reply broke off: ${reason}. Nothing was added to the note.`
  }
  return problemText(problem)
}

export class Writer {
  private readonly deps: WriterDeps
  private running: { abort: AbortController; insert: StreamInsert } | null = null

  constructor(deps: WriterDeps) {
    this.deps = deps
  }

  /** Whether a reply is streaming into a note (so Stop applies). */
  get busy(): boolean {
    return this.running !== null
  }

  /** Stop the reply streaming in; what arrived stays in the note. */
  stop(): void {
    this.running?.abort.abort()
  }

  /**
   * The plugin is unloading: keep what arrived as one undo step now, while the editor still maps
   * the range, and stop the request. Nothing more goes into the note.
   */
  dispose(): void {
    const running = this.running
    if (!running) return
    running.insert.finish()
    running.abort.abort()
  }

  /** Continue here: the next lines, from the text before the cursor, inserted at the cursor. */
  async continueHere(target: Target, focusFile: string | null): Promise<void> {
    const cursor = target.state.selection.main.to
    const before = target.state.doc.sliceString(0, cursor)
    if (!before.trim()) {
      this.deps.notice('Write something first: Continue here carries on from the text before the cursor.')
      return
    }
    const text = textBefore(before)
    await this.write(target, cursor, (deps, campaign, signal) =>
      streamContinue(deps.serverUrl(), campaign.id, text, focusFile, signal, deps.fetchFn),
      joinGap,
    )
  }

  /** A quick button: its reply goes after the selection (its context) or at the cursor. */
  async quick(target: Target, button: string, focusFile: string | null): Promise<void> {
    const { from, to } = target.state.selection.main
    const input = quickInput(target.state.doc.sliceString(from, to))
    await this.write(target, to, (deps, campaign, signal) =>
      streamQuick(deps.serverUrl(), campaign.id, button, input, focusFile, signal, deps.fetchFn),
      blockGap,
    )
  }

  private async write(
    target: Target,
    at: number,
    open: (deps: WriterDeps, campaign: CampaignRef, signal: AbortSignal) => AsyncIterable<ChatEvent>,
    /** What goes before the first piece, from the note's text before it as it is then. */
    gap: (before: string, first: string) => string,
  ): Promise<void> {
    if (this.running) {
      this.deps.notice('LoreIQ is already writing. Stop it first, or wait for it to finish.')
      return
    }
    const campaign = this.deps.campaign()
    if (!campaign) {
      this.deps.explain()
      return
    }
    const abort = new AbortController()
    // The DM edited inside the reply as it streamed: stop asking, and leave the note as it is.
    const insert = new StreamInsert(target, at, () => abort.abort())
    this.running = { abort, insert }
    let started = false
    const conflict = () =>
      this.deps.notice(
        'LoreIQ stopped writing because the note changed inside its text. What it wrote stays, but one undo won’t remove it.',
      )
    try {
      const events = open(this.deps, campaign, abort.signal)
      for await (const event of tellFallback(events, this.deps.notice)) {
        if (event.type === 'token') {
          // The DM may have typed at the cursor while waiting: the gap fits the note as it is now.
          insert.append(started ? event.text : gap(insert.before, event.text) + event.text)
          started = true
        } else if (event.type === 'error') {
          throw new ChatError(event.code, event.message, started)
        }
      }
      if (insert.conflicted) conflict()
      else insert.finish()
    } catch (error) {
      if (insert.conflicted) {
        conflict()
        return
      }
      if (isAbort(error)) {
        insert.finish()
        return
      }
      insert.cancel()
      const problem: ChatProblem =
        error instanceof ChatError
          ? { code: error.code, message: error.message, partway: error.partway || started }
          : { code: 'api_error', message: String(error), partway: started }
      this.deps.notice(writeProblemText(problem))
      this.deps.onFailure()
    } finally {
      this.running = null
    }
  }
}
