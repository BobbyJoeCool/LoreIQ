// Applying the changes the DM kept, through Obsidian: in the open editor when the note is still
// open there (one undo step, unsaved typing included), else through the vault. Either way the
// note must be exactly as it was when the DM asked, or nothing changes.

import { isolateHistory } from '@codemirror/commands'
import { Transaction } from '@codemirror/state'
import type { Target } from '../editor/streamInsert'
import { noteEdit, type Proposal } from './proposal'

export interface NoteAccess {
  /** The note's editor, if it's still open in one. */
  editor(): Target | null
  /** Change the note's file through the vault: `change` gets its text and returns the new text. */
  process(change: (text: string) => string): Promise<void>
}

export type ApplyResult = 'applied' | 'stale'

class StaleNote extends Error {}

/** Make the kept changes, or report the note changed since the DM asked. */
export async function applyProposal(access: NoteAccess, proposal: Proposal, keep: boolean[]): Promise<ApplyResult> {
  const editor = access.editor()
  if (editor) {
    const edit = noteEdit(editor.state.doc.toString(), proposal, keep)
    if (!edit) return 'stale'
    editor.dispatch({
      changes: { from: edit.from, to: edit.to, insert: edit.insert },
      annotations: [isolateHistory.of('full'), Transaction.userEvent.of('input.loreiq')],
    })
    return 'applied'
  }
  try {
    await access.process((text) => {
      const edit = noteEdit(text, proposal, keep)
      if (!edit) throw new StaleNote()
      return edit.text
    })
    return 'applied'
  } catch (error) {
    if (error instanceof StaleNote) return 'stale'
    throw error
  }
}
