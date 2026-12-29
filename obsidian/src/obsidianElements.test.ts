import { describe, expect, it } from 'vitest'
import { MODAL_ELEMENTS, VIEW_ELEMENTS } from '../test/obsidian'
import { ChatView } from './chat/ChatView'
import { EditModal } from './edit/EditModal'
import { ConfirmHailIQModal } from './hailiq/ConfirmModal'

// Obsidian makes these elements in its constructors and uses them while opening. A subclass field
// of the same name is reset to undefined after Obsidian's constructor runs, and the view or modal
// then fails to open (#122). Some of the names aren't in Obsidian's types, so only a test sees it.
describe("Obsidian's own elements survive our constructors", () => {
  it.each(VIEW_ELEMENTS)('the chat view keeps %s', (name) => {
    const view = new ChatView({} as never, {} as never)
    expect(Reflect.get(view, name)).toBeDefined()
  })

  it.each(MODAL_ELEMENTS)('the edit modal keeps %s', (name) => {
    const modal = new EditModal({} as never, {} as never, 'Suggest an edit')
    expect(Reflect.get(modal, name)).toBeDefined()
  })

  it.each(MODAL_ELEMENTS)('the HailIQ confirmation keeps %s', (name) => {
    const modal = new ConfirmHailIQModal({} as never, {} as never, async () => null, () => {})
    expect(Reflect.get(modal, name)).toBeDefined()
  })
})
