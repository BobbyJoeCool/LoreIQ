// The note open in Obsidian's main area, which the chat sends as focus_file so the Co-DM ranks it
// first. While the DM types in the chat panel, the open note is still the last one in the main
// area, so it comes from the main area's most recent leaf, never the sidebar.

import type { EventRef } from 'obsidian'

export interface OpenNote {
  /** The note's path in the vault, as the server's index names it. */
  path: string
  /** The note's name without ".md", for the panel. */
  name: string
}

/** What the tracker needs of a file: Obsidian's TFile has these. */
interface FileLike {
  path: string
  basename: string
  extension: string
}

/** What the tracker needs of Obsidian's workspace and vault. */
export interface NoteSource {
  workspace: {
    getMostRecentLeaf(): { view: unknown } | null
    on(name: 'active-leaf-change', callback: () => unknown): EventRef
    on(name: 'file-open', callback: () => unknown): EventRef
  }
  vault: {
    on(name: 'rename', callback: () => unknown): EventRef
  }
}

/** The Markdown note a view shows, or null for an empty tab, a PDF, an image or a canvas. */
export function noteIn(view: unknown): OpenNote | null {
  const file = (view as { file?: FileLike | null } | null)?.file
  if (!file || file.extension !== 'md') return null
  return { path: file.path, name: file.basename }
}

/** The focus_file to send: the open note's path, unless there's none or the DM turned it off. */
export function focusFile(note: OpenNote | null, useOpenNote: boolean): string | null {
  return useOpenNote && note ? note.path : null
}

function same(a: OpenNote | null, b: OpenNote | null): boolean {
  return a?.path === b?.path && a?.name === b?.name
}

/**
 * Follow the open note: on a leaf change, a file opening in a tab, and a rename, so the panel
 * names the right note without a reload. `register` hands each event to the view, which lets go
 * of them when it closes.
 */
export class OpenNoteTracker {
  note: OpenNote | null = null
  private readonly source: NoteSource
  private readonly onChange: (note: OpenNote | null) => void

  constructor(source: NoteSource, onChange: (note: OpenNote | null) => void) {
    this.source = source
    this.onChange = onChange
  }

  /** Start following, and read the note open now. */
  start(register: (ref: EventRef) => void): void {
    const update = () => this.update()
    register(this.source.workspace.on('active-leaf-change', update))
    register(this.source.workspace.on('file-open', update))
    register(this.source.vault.on('rename', update))
    this.update()
  }

  /** Read the open note again; tell the view only when it changed. */
  update(): void {
    const note = noteIn(this.source.workspace.getMostRecentLeaf()?.view ?? null)
    if (same(note, this.note)) return
    this.note = note
    this.onChange(note)
  }
}
