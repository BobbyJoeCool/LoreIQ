import { describe, expect, it, vi } from 'vitest'
import type { EventRef } from 'obsidian'
import { focusFile, type NoteSource, noteIn, OpenNoteTracker } from './openNote'

const note = (path: string) => {
  const name = path.split('/').pop() ?? path
  const dot = name.lastIndexOf('.')
  return { file: { path, basename: name.slice(0, dot), extension: name.slice(dot + 1) } }
}

/** A workspace whose main area shows `view`, with events the test can fire. */
function fakeSource() {
  const handlers = new Map<string, () => unknown>()
  const state: { view: unknown } = { view: null }
  const on = (name: string, callback: () => unknown): EventRef => {
    handlers.set(name, callback)
    return { name } as unknown as EventRef
  }
  const source: NoteSource = {
    workspace: { getMostRecentLeaf: () => ({ view: state.view }), on },
    vault: { on },
  }
  const fire = (name: string) => handlers.get(name)?.()
  return { source, state, fire, handlers }
}

describe('noteIn', () => {
  it('names a Markdown note by its vault path and its name', () => {
    expect(noteIn(note('Places/Port Vell.md'))).toEqual({ path: 'Places/Port Vell.md', name: 'Port Vell' })
  })

  it.each([
    ['an empty tab', {}],
    ['no view', null],
    ['a PDF', note('Maps/Region.pdf')],
    ['a canvas', note('Plans/Arc.canvas')],
  ])('has no note for %s', (_label, view) => {
    expect(noteIn(view)).toBeNull()
  })
})

describe('focusFile', () => {
  const open = { path: 'Places/Port Vell.md', name: 'Port Vell' }

  it('sends the open note when the toggle is on', () => {
    expect(focusFile(open, true)).toBe('Places/Port Vell.md')
  })

  it('sends nothing when the toggle is off', () => {
    expect(focusFile(open, false)).toBeNull()
  })

  it('sends nothing when no note is open', () => {
    expect(focusFile(null, true)).toBeNull()
  })
})

describe('OpenNoteTracker', () => {
  it('reads the note open when it starts, and registers each event', () => {
    const { source, state, handlers } = fakeSource()
    state.view = note('NPCs/Mira.md')
    const onChange = vi.fn()
    const registered: EventRef[] = []

    const tracker = new OpenNoteTracker(source, onChange)
    tracker.start((ref) => registered.push(ref))

    expect(tracker.note).toEqual({ path: 'NPCs/Mira.md', name: 'Mira' })
    expect(onChange).toHaveBeenCalledWith({ path: 'NPCs/Mira.md', name: 'Mira' })
    expect([...handlers.keys()].sort()).toEqual(['active-leaf-change', 'file-open', 'rename'])
    expect(registered).toHaveLength(3)
  })

  it.each(['active-leaf-change', 'file-open', 'rename'])('follows the note on %s', (event) => {
    const { source, state, fire } = fakeSource()
    state.view = note('NPCs/Mira.md')
    const onChange = vi.fn()
    const tracker = new OpenNoteTracker(source, onChange)
    tracker.start(() => {})

    state.view = note('Places/Port Vell.md')
    fire(event)

    expect(tracker.note).toEqual({ path: 'Places/Port Vell.md', name: 'Port Vell' })
    expect(onChange).toHaveBeenLastCalledWith({ path: 'Places/Port Vell.md', name: 'Port Vell' })
  })

  it('stays quiet when focus moves without the note changing (into the chat panel)', () => {
    const { source, state, fire } = fakeSource()
    state.view = note('NPCs/Mira.md')
    const onChange = vi.fn()
    new OpenNoteTracker(source, onChange).start(() => {})

    fire('active-leaf-change')

    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('has no note once the main area shows a non-Markdown file', () => {
    const { source, state, fire } = fakeSource()
    state.view = note('NPCs/Mira.md')
    const tracker = new OpenNoteTracker(source, () => {})
    tracker.start(() => {})

    state.view = note('Maps/Region.pdf')
    fire('file-open')

    expect(tracker.note).toBeNull()
  })

  it('has no note when nothing is open in the main area', () => {
    const source: NoteSource = {
      workspace: { getMostRecentLeaf: () => null, on: () => ({}) as EventRef },
      vault: { on: () => ({}) as EventRef },
    }
    const tracker = new OpenNoteTracker(source, () => {})
    tracker.start(() => {})

    expect(tracker.note).toBeNull()
  })
})
