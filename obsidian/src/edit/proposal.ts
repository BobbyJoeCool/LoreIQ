// Suggest an edit: what is sent (the whole note or the selection), the Co-DM's proposal as a diff,
// and the edit the DM's ticked changes make, refused when the note changed in the meantime.

import { ChatError, type ChatEvent } from '../chat/api'
import { applyChanges, cleanProposal, type Diff, diffLines } from './diff'

/** The most text sent to be edited (Bob, #113): it fits Prep's context with lore and the reply. */
export const MAX_EDIT_CHARS = 6000

/** The note as it was asked about, and the part of it to edit. */
export interface EditTarget {
  /** The whole note's text when the DM asked. */
  original: string
  /** The part to edit: the selection, or the whole note. */
  from: number
  to: number
  /** Whether the DM selected the part. */
  selection: boolean
}

export interface Proposal {
  target: EditTarget
  diff: Diff
}

/** The note and the part to edit: the selection when there is one, else the whole note. */
export function editTarget(note: string, from: number, to: number): EditTarget {
  return from === to
    ? { original: note, from: 0, to: note.length, selection: false }
    : { original: note, from, to, selection: true }
}

/** The text sent to be edited. */
export function partOf(target: EditTarget): string {
  return target.original.slice(target.from, target.to)
}

/** Why the part can't be sent, or null when it can. */
export function cantSend(target: EditTarget): string | null {
  const length = partOf(target).length
  if (!partOf(target).trim()) {
    return target.selection ? 'The selection is empty.' : 'This note is empty: there is nothing to edit.'
  }
  if (length <= MAX_EDIT_CHARS) return null
  const size = `${length.toLocaleString('en')} characters; up to ${MAX_EDIT_CHARS.toLocaleString('en')}`
  return target.selection
    ? `The selection is too long to edit (${size}). Select less and ask again.`
    : `This note is too long to edit whole (${size}). Select the part to change and ask again.`
}

/** Collect the proposal as it streams, then diff it against the part. An error event throws. */
export async function collectProposal(events: AsyncIterable<ChatEvent>, target: EditTarget): Promise<Proposal> {
  let text = ''
  for await (const event of events) {
    if (event.type === 'token') text += event.text
    else if (event.type === 'error') throw new ChatError(event.code, event.message, text.length > 0)
  }
  const part = partOf(target)
  return { target, diff: diffLines(part, cleanProposal(part, text)) }
}

/** The change to make in the note: its part replaced by the part with the kept changes made. */
export interface NoteEdit {
  from: number
  to: number
  insert: string
  /** The whole note after the edit. */
  text: string
}

/**
 * The edit the kept changes make, or null when the note isn't what it was when the DM asked
 * (it changed in the meantime): then nothing is applied.
 */
export function noteEdit(current: string, proposal: Proposal, keep: boolean[]): NoteEdit | null {
  const { target } = proposal
  if (current !== target.original) return null
  const insert = applyChanges(proposal.diff, keep)
  return {
    from: target.from,
    to: target.to,
    insert,
    text: target.original.slice(0, target.from) + insert + target.original.slice(target.to),
  }
}
