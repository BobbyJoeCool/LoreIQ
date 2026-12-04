// Every campaign's conversation, kept in memory while the page is open (D34):
// switching campaigns and back returns to the same conversation; reloading
// starts fresh (D7). The store sits above the router, so a chat screen can come
// and go without losing its campaign's turns or draft.
import { createContext, useContext } from 'react'
import { initialState, reducer, type Action, type State } from './chatState'

export class ChatStore {
  private states = new Map<number, State>()
  private listeners = new Set<() => void>()
  private lastId = 0

  /** The campaign's conversation (the same object until it changes). */
  get = (campaignId: number): State => this.states.get(campaignId) ?? initialState

  dispatch = (campaignId: number, action: Action) => {
    this.states.set(campaignId, reducer(this.get(campaignId), action))
    this.emit()
  }

  /** Drop a deleted campaign's conversation; a new campaign could reuse its id. */
  forget = (campaignId: number) => {
    if (this.states.delete(campaignId)) this.emit()
  }

  /** Turn ids, unique across every conversation and every visit to a screen. */
  nextId = () => ++this.lastId

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit() {
    for (const listener of this.listeners) listener()
  }
}

export const ChatStoreContext = createContext<ChatStore | null>(null)

export function useChatStore(): ChatStore {
  const store = useContext(ChatStoreContext)
  if (!store) throw new Error('useChatStore needs a ChatStoreContext provider (see App.tsx)')
  return store
}
