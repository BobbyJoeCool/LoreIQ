// A CodeMirror editor without a view, for tests: a document, a selection and undo history, with a
// dispatch that maps streaming inserts as the plugin's editor extension does in Obsidian.

import { history } from '@codemirror/commands'
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import { StreamInsert, type Target } from '../src/editor/streamInsert'

export interface TestEditor extends Target {
  readonly text: string
  dispatch(spec: TransactionSpec | Transaction): void
}

/** An editor holding `doc`, with the cursor at `|` (removed) or a selection between `[` and `]`. */
export function testEditor(doc: string): TestEditor {
  let selection = EditorSelection.single(doc.length)
  let text = doc
  const cursor = doc.indexOf('|')
  if (cursor !== -1) {
    text = doc.slice(0, cursor) + doc.slice(cursor + 1)
    selection = EditorSelection.single(cursor)
  } else if (doc.includes('[')) {
    const from = doc.indexOf('[')
    text = doc.replace('[', '').replace(']', '')
    const to = doc.indexOf(']') - 1
    selection = EditorSelection.single(from, to)
  }
  let state = EditorState.create({ doc: text, selection, extensions: [history()] })
  const editor: TestEditor = {
    get state() {
      return state
    },
    get text() {
      return state.doc.toString()
    },
    dispatch(spec) {
      const tr = spec instanceof Transaction ? spec : state.update(spec)
      state = tr.state
      if (tr.docChanged) StreamInsert.mapAll(editor, tr.changes)
    },
  }
  return editor
}
