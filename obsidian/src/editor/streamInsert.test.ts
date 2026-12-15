import { undo } from '@codemirror/commands'
import { describe, expect, it } from 'vitest'
import { testEditor } from '../../test/editor'
import { StreamInsert } from './streamInsert'

describe('StreamInsert', () => {
  it('writes each piece at the cursor as it arrives', () => {
    const editor = testEditor('Every dawn he| and then.')
    const insert = new StreamInsert(editor, editor.state.selection.main.head)

    insert.append(' walks')
    expect(editor.text).toBe('Every dawn he walks and then.')
    insert.append(' the sea wall')
    expect(editor.text).toBe('Every dawn he walks the sea wall and then.')
  })

  it('is removed by one undo once finished', () => {
    const editor = testEditor('Every dawn he|')
    const insert = new StreamInsert(editor, editor.state.selection.main.head)
    insert.append(' walks')
    insert.append(' the sea wall.')

    insert.finish()
    expect(editor.text).toBe('Every dawn he walks the sea wall.')
    undo(editor)

    expect(editor.text).toBe('Every dawn he')
  })

  it("leaves the DM's earlier typing to its own undo step", () => {
    const editor = testEditor('Notes|')
    editor.dispatch({ changes: { from: 5, insert: ' on Borin.' } })
    const insert = new StreamInsert(editor, editor.state.doc.length)
    insert.append(' He forges.')
    insert.finish()

    undo(editor)

    expect(editor.text).toBe('Notes on Borin.')
  })

  it('takes everything back out when cancelled, leaving no undo step', () => {
    const editor = testEditor('Every dawn he|')
    const insert = new StreamInsert(editor, editor.state.selection.main.head)
    insert.append(' walks')

    insert.cancel()

    expect(editor.text).toBe('Every dawn he')
    expect(undo(editor)).toBe(false)
  })

  it('follows edits made before it while text streams in', () => {
    const editor = testEditor('Title\n\nBody|')
    const insert = new StreamInsert(editor, editor.state.doc.length)
    insert.append(' one')
    editor.dispatch({ changes: { from: 0, insert: '# ' } })
    insert.append(' two')

    insert.finish()
    expect(editor.text).toBe('# Title\n\nBody one two')
    undo(editor)
    expect(editor.text).toBe('# Title\n\nBody')
  })

  it('reads back what streamed in and the text before it', () => {
    const editor = testEditor('Before|after')
    const insert = new StreamInsert(editor, 6)
    insert.append('MID')

    expect(insert.text).toBe('MID')
    expect(insert.before).toBe('Before')
  })

  it('does nothing more once finished', () => {
    const editor = testEditor('A|')
    const insert = new StreamInsert(editor, 1)
    insert.append('B')
    insert.finish()

    insert.append('C')
    insert.cancel()

    expect(editor.text).toBe('AB')
  })
})
