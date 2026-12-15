// A reply written into the note as it streams, undone in one step. Each piece goes in outside the
// undo history; when the reply ends, the streamed text is swapped for the same text as one change
// that is in it. A reply that fails or is cancelled is taken out again, leaving the note as it was.
//
// The range holds only the model's text. It follows the DM's edits elsewhere while text streams in
// (the editor extension below maps it through every change), and typing at either end stays
// outside it, so taking the reply out never takes the DM's words with it. An edit inside the
// streaming text stops the insert: what's there stays, and `onConflict` is told.

import { isolateHistory } from '@codemirror/commands'
import { type ChangeDesc, type EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import { EditorView, type ViewUpdate } from '@codemirror/view'

/** What a StreamInsert needs of CodeMirror's EditorView. */
export interface Target {
  readonly state: EditorState
  dispatch(spec: TransactionSpec): void
}

const live = new Set<StreamInsert>()

/** Map each streaming range through the editor's changes. Registered once by the plugin. */
export const followStreams = EditorView.updateListener.of((update: ViewUpdate) => {
  if (update.docChanged) StreamInsert.mapAll(update.view, update.changes)
})

export class StreamInsert {
  private readonly target: Target
  private from: number
  private to: number
  private done = false
  /** True while this insert's own piece goes in, so the range grows to take it. */
  private writing = false
  /** Whether an edit inside the streaming text stopped the insert. */
  conflicted = false
  private readonly onConflict: () => void

  constructor(target: Target, at: number, onConflict: () => void = () => {}) {
    this.target = target
    this.from = at
    this.to = at
    this.onConflict = onConflict
    live.add(this)
  }

  /** Move every streaming range in `target` through a change to its document. */
  static mapAll(target: Target, changes: ChangeDesc): void {
    for (const insert of live) if (insert.target === target) insert.mapThrough(changes)
  }

  /** The text streamed in so far. */
  get text(): string {
    return this.target.state.doc.sliceString(this.from, this.to)
  }

  /** The note's text before the insertion point. */
  get before(): string {
    return this.target.state.doc.sliceString(0, this.from)
  }

  /** Add a piece at the end of what's streamed in, outside the undo history. */
  append(piece: string): void {
    if (this.done || !piece) return
    this.writing = true
    try {
      this.target.dispatch({
        changes: { from: this.to, insert: piece },
        annotations: Transaction.addToHistory.of(false),
      })
    } finally {
      this.writing = false
    }
  }

  /** Keep what streamed in, as one step that a single undo removes. */
  finish(): void {
    if (this.done) return
    this.close()
    const text = this.text
    if (!text) return
    this.target.dispatch({
      changes: { from: this.from, to: this.to },
      annotations: Transaction.addToHistory.of(false),
    })
    this.target.dispatch({
      changes: { from: this.from, insert: text },
      annotations: [isolateHistory.of('full'), Transaction.userEvent.of('input.loreiq')],
    })
  }

  /** Take out what streamed in: the note is as it was. */
  cancel(): void {
    if (this.done) return
    this.close()
    if (this.from === this.to) return
    this.target.dispatch({
      changes: { from: this.from, to: this.to },
      annotations: Transaction.addToHistory.of(false),
    })
  }

  private close(): void {
    this.done = true
    live.delete(this)
  }

  /**
   * Follow a change to the document. This insert's own piece extends the range; anyone else's
   * typing at either end stays outside it (before the start, after the end; after an empty range,
   * so the reply follows what the DM typed at the cursor). A change inside the text stops it.
   */
  mapThrough(changes: ChangeDesc): void {
    if (this.writing) {
      this.from = changes.mapPos(this.from, -1)
      this.to = changes.mapPos(this.to, 1)
      return
    }
    let inside = false
    changes.iterChangedRanges((fromA, toA) => {
      if (toA > this.from && fromA < this.to) inside = true
    })
    if (inside) {
      this.conflicted = true
      this.close()
      this.onConflict()
      return
    }
    if (this.from === this.to) {
      this.from = this.to = changes.mapPos(this.from, 1)
    } else {
      this.from = changes.mapPos(this.from, 1)
      this.to = changes.mapPos(this.to, -1)
    }
  }
}
