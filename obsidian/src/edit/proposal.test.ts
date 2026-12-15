import { describe, expect, it } from 'vitest'
import type { ChatEvent } from '../chat/api'
import { cantSend, collectProposal, editTarget, MAX_EDIT_CHARS, noteEdit, partOf } from './proposal'

const NOTE = '---\nrace: dwarf\n---\n# Borin\n\nThe smith.\n'

async function* events(...list: ChatEvent[]): AsyncGenerator<ChatEvent> {
  for (const event of list) yield event
}

const tokens = (...pieces: string[]): ChatEvent[] => [
  { type: 'sources', entries: [], search_note: null },
  ...pieces.map((text) => ({ type: 'token' as const, text })),
  { type: 'done' },
]

describe('editTarget', () => {
  it('is the whole note, frontmatter included, with no selection', () => {
    const target = editTarget(NOTE, 5, 5)

    expect(partOf(target)).toBe(NOTE)
    expect(target.selection).toBe(false)
  })

  it('is the selection when there is one', () => {
    const from = NOTE.indexOf('The smith.')
    const target = editTarget(NOTE, from, from + 'The smith.'.length)

    expect(partOf(target)).toBe('The smith.')
    expect(target.selection).toBe(true)
  })
})

describe('cantSend', () => {
  it('sends a note within the limit', () => {
    expect(cantSend(editTarget(NOTE, 0, 0))).toBeNull()
  })

  it('asks for a selection when the whole note is too long', () => {
    const long = 'x'.repeat(MAX_EDIT_CHARS + 1)

    expect(cantSend(editTarget(long, 0, 0))).toBe(
      'This note is too long to edit whole (6,001 characters; up to 6,000). Select the part to change and ask again.',
    )
  })

  it('asks for less when the selection is too long', () => {
    const long = 'x'.repeat(MAX_EDIT_CHARS + 10)

    expect(cantSend(editTarget(long, 0, MAX_EDIT_CHARS + 1))).toContain('The selection is too long')
  })

  it('has nothing to edit in an empty note', () => {
    expect(cantSend(editTarget('  \n', 0, 0))).toContain('nothing to edit')
  })
})

describe('collectProposal', () => {
  it('diffs the streamed text against the part', async () => {
    const target = editTarget(NOTE, 0, 0)

    const proposal = await collectProposal(events(...tokens(NOTE.replace('dwarf', 'duergar'))), target)

    expect(proposal.diff.changes).toHaveLength(1)
  })

  it('throws on an error event, marking text that had arrived', async () => {
    const stream = events({ type: 'token', text: '# Bo' }, { type: 'error', code: 'ollama_error', message: 'boom' })

    await expect(collectProposal(stream, editTarget(NOTE, 0, 0))).rejects.toMatchObject({
      code: 'ollama_error',
      partway: true,
    })
  })
})

describe('noteEdit', () => {
  it('makes the kept changes in the whole note', async () => {
    const after = NOTE.replace('dwarf', 'duergar').replace('The smith.', 'The smith of Brinemoor.')
    const proposal = await collectProposal(events(...tokens(after)), editTarget(NOTE, 0, 0))

    expect(noteEdit(NOTE, proposal, [true, true])?.text).toBe(after)
    expect(noteEdit(NOTE, proposal, [false, true])?.text).toBe(NOTE.replace('The smith.', 'The smith of Brinemoor.'))
  })

  it('replaces only the selection, leaving the rest of the note', async () => {
    const from = NOTE.indexOf('The smith.')
    const target = editTarget(NOTE, from, from + 'The smith.'.length)
    const proposal = await collectProposal(events(...tokens('The smith of Brinemoor.')), target)

    const edit = noteEdit(NOTE, proposal, [true])

    expect(edit).toMatchObject({ from, to: from + 10, insert: 'The smith of Brinemoor.' })
    expect(edit?.text).toBe(NOTE.replace('The smith.', 'The smith of Brinemoor.'))
  })

  it('keeps the space at the end of a selection when the change is accepted', async () => {
    const note = 'The smith lives here.'
    const target = editTarget(note, 0, 'The smith '.length)
    const proposal = await collectProposal(events(...tokens('The mayor ')), target)

    expect(noteEdit(note, proposal, [true])?.text).toBe('The mayor lives here.')
  })

  it('refuses when the note changed since the DM asked', async () => {
    const proposal = await collectProposal(events(...tokens(NOTE.replace('dwarf', 'duergar'))), editTarget(NOTE, 0, 0))

    expect(noteEdit(`${NOTE}A new line.\n`, proposal, [true])).toBeNull()
  })
})
