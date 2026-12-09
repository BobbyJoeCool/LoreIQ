// Unit tests for ChatStore: each campaign's conversation, kept apart, and its subscribers.
import { describe, expect, it, vi } from 'vitest'
import { initialState } from './chatState'
import { ChatStore, conversationKey } from './chatStore'

describe('ChatStore', () => {
  it('starts every campaign with an empty conversation', () => {
    expect(new ChatStore().get('5@t')).toBe(initialState)
  })

  it('keeps campaigns apart and tells subscribers about changes', () => {
    const store = new ChatStore()
    const listener = vi.fn()
    store.subscribe(listener)

    store.dispatch('1@t', { type: 'draft', text: 'Alpha' })

    expect(store.get('1@t').draft).toBe('Alpha')
    expect(store.get('2@t').draft).toBe('')
    expect(listener).toHaveBeenCalledOnce()
  })

  it('returns the same object until the conversation changes', () => {
    const store = new ChatStore()
    store.dispatch('1@t', { type: 'draft', text: 'x' })

    expect(store.get('1@t')).toBe(store.get('1@t'))
  })

  it("forgets a deleted campaign's conversation", () => {
    const store = new ChatStore()
    store.dispatch('1@t', { type: 'draft', text: 'x' })
    const listener = vi.fn()
    store.subscribe(listener)

    store.forget('1@t')
    store.forget('1@t')

    expect(store.get('1@t')).toBe(initialState)
    expect(listener).toHaveBeenCalledOnce()
  })

  it('hands out turn ids that never repeat', () => {
    const store = new ChatStore()

    expect([store.nextId(), store.nextId(), store.nextId()]).toEqual([1, 2, 3])
  })

  it('stops telling a listener once it unsubscribes', () => {
    const store = new ChatStore()
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    unsubscribe()
    store.dispatch('1@t', { type: 'draft', text: 'x' })

    expect(listener).not.toHaveBeenCalled()
  })

  it('keys a conversation by the campaign id and when it was created', () => {
    const first = conversationKey({ id: 3, created_at: '2026-12-01T09:00:00.000Z' })
    const reused = conversationKey({ id: 3, created_at: '2026-12-04T12:00:00.000Z' })

    expect(first).toBe('3@2026-12-01T09:00:00.000Z')
    expect(reused).not.toBe(first)
  })
})
