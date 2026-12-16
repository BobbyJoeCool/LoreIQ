// The chat panel's note buttons. Edit note: what's typed in the message box becomes a Suggest an
// edit request for the open note. Fill template: the Co-DM fills the open note's empty headings
// and fields from its template. These decide whether each can be pressed, and say why not.

import { MAX_REQUEST } from '../edit/flow'
import type { OpenNote } from './openNote'

export interface EditButtonState {
  enabled: boolean
  /** The button's tooltip: what it will do, or why it can't. */
  hint: string
}

export function editButton(note: OpenNote | null, draft: string, available: boolean): EditButtonState {
  if (!available) return { enabled: false, hint: 'Edit note needs LoreIQ running' }
  if (!note) return { enabled: false, hint: 'Open a note to edit it' }
  const request = draft.trim()
  if (!request) return { enabled: false, hint: `Type what should change in ${note.name}, then press Edit note` }
  if (request.length > MAX_REQUEST) {
    return { enabled: false, hint: `An edit request is up to ${MAX_REQUEST} characters` }
  }
  return { enabled: true, hint: `Suggest this edit to ${note.name} (or its selection)` }
}

/** The Fill template button: on with LoreIQ there and a note open. */
export function fillButton(note: OpenNote | null, available: boolean): EditButtonState {
  if (!available) return { enabled: false, hint: 'Fill template needs LoreIQ running' }
  if (!note) return { enabled: false, hint: 'Open a note made from a template to fill it out' }
  return { enabled: true, hint: `Fill the empty headings and fields of ${note.name} from its template` }
}
