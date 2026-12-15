import { undo } from '@codemirror/commands'
import { describe, expect, it, vi } from 'vitest'
import { testEditor } from '../../test/editor'
import type { ChatEvent } from '../chat/api'
import { applyProposal, type NoteAccess } from './apply'
import { collectProposal, editTarget } from './proposal'

const NOTE = '# Borin\n\nThe smith.\n\n- He owes the guild.\n'
const AFTER = '# Borin Ironhand\n\nThe smith.\n\n- He owes the guild.\n- The mayor wants him gone.\n'

async function* events(text: string): AsyncGenerator<ChatEvent> {
  yield { type: 'token', text }
  yield { type: 'done' }
}

const proposal = () => collectProposal(events(AFTER), editTarget(NOTE, 0, 0))

/** A note's file on "disk", changed only through process. */
function vault(text: string) {
  const file = { text }
  const access: NoteAccess = {
    editor: () => null,
    process: vi.fn(async (change: (text: string) => string) => {
      file.text = change(file.text)
    }),
  }
  return { file, access }
}

describe('applyProposal in the open editor', () => {
  it('makes the kept changes as one undo step', async () => {
    const editor = testEditor(NOTE)
    const access: NoteAccess = { editor: () => editor, process: vi.fn() }

    expect(await applyProposal(access, await proposal(), [true, true])).toBe('applied')
    expect(editor.text).toBe(AFTER)
    undo(editor)
    expect(editor.text).toBe(NOTE)
    expect(access.process).not.toHaveBeenCalled()
  })

  it('makes only the ticked changes', async () => {
    const editor = testEditor(NOTE)

    await applyProposal({ editor: () => editor, process: vi.fn() }, await proposal(), [false, true])

    expect(editor.text).toBe(`${NOTE}- The mayor wants him gone.\n`)
  })

  it('changes nothing when the note changed since the DM asked', async () => {
    const editor = testEditor(`${NOTE}Typed meanwhile.\n`)

    expect(await applyProposal({ editor: () => editor, process: vi.fn() }, await proposal(), [true, true])).toBe('stale')
    expect(editor.text).toBe(`${NOTE}Typed meanwhile.\n`)
  })
})

describe('applyProposal through the vault', () => {
  it('writes the kept changes when the note is no longer open', async () => {
    const { file, access } = vault(NOTE)

    expect(await applyProposal(access, await proposal(), [true, true])).toBe('applied')
    expect(file.text).toBe(AFTER)
  })

  it('never overwrites a note that changed in the meantime', async () => {
    const { file, access } = vault(`${NOTE}Changed elsewhere.\n`)

    expect(await applyProposal(access, await proposal(), [true, true])).toBe('stale')
    expect(file.text).toBe(`${NOTE}Changed elsewhere.\n`)
  })

  it('passes on other failures', async () => {
    const access: NoteAccess = {
      editor: () => null,
      process: async () => {
        throw new Error('disk full')
      },
    }

    await expect(applyProposal(access, await proposal(), [true, true])).rejects.toThrow('disk full')
  })
})
