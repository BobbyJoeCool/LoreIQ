// Every campaign's conversation, kept in memory while the page is open (D34):
// switching campaigns and back returns to the same conversation; reloading
// starts fresh (D7). The store sits above the router, so a chat screen can come
// and go without losing its campaign's turns or draft.
import { createContext, useContext } from 'react'
import type { Campaign } from '../api/client'
import { initialState, reducer, type Action, type State } from './chatState'

export type ChatCampaign = Pick<Campaign, 'id' | 'created_at'>

/** Which conversation belongs to a campaign: its id *and* when it was created.
 *  SQLite can give a new campaign the id of one just deleted (here or on another
 *  device), and the new campaign mustn't inherit the old one's conversation. */
export function conversationKey(campaign: ChatCampaign): string {
  return `${campaign.id}@${campaign.created_at}`
}

export class ChatStore {
  private states = new Map<string, State>()
  private listeners = new Set<() => void>()
  private lastId = 0

  /** A conversation, by conversationKey (the same object until it changes). */
  get = (key: string): State => this.states.get(key) ?? initialState

  dispatch = (key: string, action: Action) => {
    this.states.set(key, reducer(this.get(key), action))
    this.emit()
  }

  /** Drop a deleted campaign's conversation, to free its memory. */
  forget = (key: string) => {
    if (this.states.delete(key)) this.emit()
  }

  /** Turn ids, unique across every conversation and every visit to a screen. */
  nextId = () => ++this.lastId

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Tell every subscriber something changed. */
  private emit() {
    for (const listener of this.listeners) listener()
  }
}

export const ChatStoreContext = createContext<ChatStore | null>(null)

/** The app's chat store; throws outside its provider. */
export function useChatStore(): ChatStore {
  const store = useContext(ChatStoreContext)
  if (!store) throw new Error('useChatStore needs a ChatStoreContext provider (see App.tsx)')
  return store
}
