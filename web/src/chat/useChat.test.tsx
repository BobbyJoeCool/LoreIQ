import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatError, type ChatEvent, type ChatMessage } from '../api/client'
import { ChatStore, ChatStoreContext, conversationKey } from './chatStore'
import { useChat } from './useChat'

/** A campaign as useChat needs it. */
const c = (id: number, created_at = '2026-12-04T10:00:00.000Z') => ({ id, created_at })

/** A provider with a fresh store, as App gives the real screens. */
function withStore(store = new ChatStore()) {
  return ({ children }: { children: ReactNode }) => (
    <ChatStoreContext.Provider value={store}>{children}</ChatStoreContext.Provider>
  )
}

const streamChat = vi.hoisted(() => vi.fn())

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  streamChat,
}))

/** A fake stream: yields the events, then optionally throws. */
function replyWith(events: ChatEvent[], error?: unknown) {
  return async function* (_campaignId: number, _messages: ChatMessage[], signal?: AbortSignal) {
    for (const event of events) {
      signal?.throwIfAborted()
      yield event
    }
    if (error) throw error
  }
}

async function sendText(result: { current: ReturnType<typeof useChat> }, text: string) {
  act(() => result.current.setDraft(text))
  await act(() => result.current.send())
}

beforeEach(() => {
  streamChat.mockReset()
})

describe('useChat', () => {
  it('adds the message and streams the reply into the next turn', async () => {
    streamChat.mockImplementation(
      replyWith([{ type: 'token', text: 'Here ' }, { type: 'token', text: 'you go' }, { type: 'done' }]),
    )
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await sendText(result, 'an innkeeper')

    expect(result.current.turns.map(({ role, content, state }) => ({ role, content, state }))).toEqual([
      { role: 'user', content: 'an innkeeper', state: 'done' },
      { role: 'assistant', content: 'Here you go', state: 'done' },
    ])
    expect(result.current.draft).toBe('')
    expect(result.current.streaming).toBe(false)
    expect(result.current.problem).toBeNull()
  })

  it('keeps the sources the reply was given on its turn, not in the next request', async () => {
    const borin = {
      id: 3,
      name: 'Borin Ironhand',
      type: 'npc',
      dm_only: false,
      score: 0.03,
      reasons: [{ kind: 'named' as const, via: null }],
    }
    streamChat.mockImplementation(
      replyWith([
        { type: 'sources', entries: [borin], search_note: "Can't reach Ollama." },
        { type: 'token', text: 'He owes the Guild.' },
        { type: 'done' },
      ]),
    )
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await sendText(result, 'What does Borin Ironhand owe?')
    await sendText(result, 'And to whom?')

    expect(result.current.turns[1].sources).toEqual({
      entries: [borin],
      searchNote: "Can't reach Ollama.",
    })
    expect(streamChat.mock.calls[1][1][1]).toEqual({ role: 'assistant', content: 'He owes the Guild.' })
  })

  it('sends the earlier turns as history', async () => {
    streamChat.mockImplementation(replyWith([{ type: 'token', text: 'one' }, { type: 'done' }]))
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await sendText(result, 'first')
    await sendText(result, 'second')

    expect(streamChat.mock.calls[1][1]).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'one' },
      { role: 'user', content: 'second' },
    ])
  })

  it('ignores a blank draft', async () => {
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await sendText(result, '   ')

    expect(streamChat).not.toHaveBeenCalled()
    expect(result.current.turns).toEqual([])
  })

  it('a failure before any reply takes the message back into the draft', async () => {
    streamChat.mockImplementation(replyWith([], new ChatError('ollama_unavailable', "Can't reach Ollama.")))
    const onFailure = vi.fn()
    const { result } = renderHook(() => useChat(c(1), { onFailure }), { wrapper: withStore() })

    await sendText(result, 'a rumor')

    expect(result.current.turns).toEqual([])
    expect(result.current.draft).toBe('a rumor')
    expect(result.current.problem).toEqual({
      code: 'ollama_unavailable',
      message: "Can't reach Ollama.",
      partway: false,
    })
    expect(onFailure).toHaveBeenCalledOnce()
  })

  it('an error event partway keeps the partial reply, marked as failed', async () => {
    streamChat.mockImplementation(
      replyWith([
        { type: 'token', text: 'Half a' },
        { type: 'error', code: 'ollama_error', message: 'boom' },
      ]),
    )
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await sendText(result, 'a twist')

    expect(result.current.turns[1]).toMatchObject({ content: 'Half a', state: 'failed' })
    expect(result.current.problem).toEqual({ code: 'ollama_error', message: 'boom', partway: true })
  })

  it('a lost connection partway keeps the partial reply', async () => {
    streamChat.mockImplementation(
      replyWith([{ type: 'token', text: 'Half' }], new ChatError('api_unreachable', 'Lost it', true)),
    )
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await sendText(result, 'a name')

    expect(result.current.turns[1]).toMatchObject({ content: 'Half', state: 'failed' })
    expect(result.current.problem?.partway).toBe(true)
  })

  it('failed partial replies are left out of the next request', async () => {
    streamChat
      .mockImplementationOnce(
        replyWith([{ type: 'token', text: 'Half' }, { type: 'error', code: 'ollama_error', message: 'x' }]),
      )
      .mockImplementationOnce(replyWith([{ type: 'done' }]))
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await sendText(result, 'first')
    await sendText(result, 'again')

    expect(streamChat.mock.calls[1][1]).toEqual([
      { role: 'user', content: 'first' },
      { role: 'user', content: 'again' },
    ])
  })

  it('Stop keeps what arrived and marks it stopped', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    streamChat.mockImplementation(async function* (_campaignId: number, _messages: ChatMessage[], signal: AbortSignal) {
      yield { type: 'token', text: 'Partial' } as ChatEvent
      await gate
      signal.throwIfAborted()
      yield { type: 'done' } as ChatEvent
    })
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    act(() => result.current.setDraft('go'))
    let sending!: Promise<void>
    act(() => {
      sending = result.current.send()
    })
    await waitFor(() => expect(result.current.turns[1]?.content).toBe('Partial'))
    expect(result.current.streaming).toBe(true)

    act(() => result.current.stop())
    release()
    await act(() => sending)

    expect(result.current.turns[1]).toMatchObject({ content: 'Partial', state: 'stopped' })
    expect(result.current.streaming).toBe(false)
    expect(result.current.problem).toBeNull()
  })

  it('Stop before anything arrived removes the empty reply but keeps the message', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    streamChat.mockImplementation(async function* (_campaignId: number, _messages: ChatMessage[], signal: AbortSignal) {
      await gate
      signal.throwIfAborted()
      yield { type: 'done' } as ChatEvent
    })
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    act(() => result.current.setDraft('go'))
    let sending!: Promise<void>
    act(() => {
      sending = result.current.send()
    })
    act(() => result.current.stop())
    release()
    await act(() => sending)

    expect(result.current.turns.map((turn) => turn.role)).toEqual(['user'])
  })

  it('leaving the screen mid-reply cancels the request', async () => {
    let signal!: AbortSignal
    streamChat.mockImplementation(async function* (_campaignId: number, _messages: ChatMessage[], given: AbortSignal) {
      signal = given
      yield { type: 'token', text: 'Partial' } as ChatEvent
      await new Promise((resolve) => given.addEventListener('abort', resolve))
      given.throwIfAborted()
    })
    const { result, unmount } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    act(() => result.current.setDraft('go'))
    let sending!: Promise<void>
    act(() => {
      sending = result.current.send()
    })
    await waitFor(() => expect(result.current.turns[1]?.content).toBe('Partial'))

    unmount()
    await sending

    expect(signal.aborted).toBe(true)
  })

  it('clearProblem clears the problem', async () => {
    streamChat.mockImplementation(replyWith([], new ChatError('ollama_error', 'x')))
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await sendText(result, 'hi')
    act(() => result.current.clearProblem())

    expect(result.current.problem).toBeNull()
  })

  it('sends to the campaign it was given', async () => {
    streamChat.mockImplementation(replyWith([{ type: 'done' }]))
    const { result } = renderHook(() => useChat(c(42)), { wrapper: withStore() })

    await sendText(result, 'hi')

    expect(streamChat.mock.calls[0][0]).toBe(42)
  })

  it("keeps each campaign's conversation and draft, and returns to it (D34)", async () => {
    streamChat.mockImplementation(replyWith([{ type: 'token', text: 'ok' }, { type: 'done' }]))
    const store = new ChatStore()
    const { result, rerender } = renderHook(({ id }) => useChat(c(id)), {
      wrapper: withStore(store),
      initialProps: { id: 1 },
    })
    await sendText(result, 'in Alpha')
    act(() => result.current.setDraft('unsent Alpha note'))

    rerender({ id: 2 })
    expect(result.current.turns).toEqual([])
    expect(result.current.draft).toBe('')
    await sendText(result, 'in Beta')

    rerender({ id: 1 })
    expect(result.current.turns.map((turn) => turn.content)).toEqual(['in Alpha', 'ok'])
    expect(result.current.draft).toBe('unsent Alpha note')
  })

  it('a conversation outlives its screen: unmount and remount restore it', async () => {
    streamChat.mockImplementation(replyWith([{ type: 'token', text: 'ok' }, { type: 'done' }]))
    const store = new ChatStore()
    const first = renderHook(() => useChat(c(1)), { wrapper: withStore(store) })
    await sendText(first.result, 'hello')
    first.unmount()

    const again = renderHook(() => useChat(c(1)), { wrapper: withStore(store) })

    expect(again.result.current.turns.map((turn) => turn.content)).toEqual(['hello', 'ok'])
  })

  it('leaving mid-reply keeps what arrived, marked stopped, for when the DM comes back', async () => {
    streamChat.mockImplementation(async function* (
      _campaignId: number,
      _messages: ChatMessage[],
      given: AbortSignal,
    ) {
      yield { type: 'token', text: 'Partial' } as ChatEvent
      await new Promise((resolve) => given.addEventListener('abort', resolve))
      given.throwIfAborted()
    })
    const store = new ChatStore()
    const first = renderHook(() => useChat(c(1)), { wrapper: withStore(store) })
    act(() => first.result.current.setDraft('go'))
    let sending!: Promise<void>
    act(() => {
      sending = first.result.current.send()
    })
    await waitFor(() => expect(first.result.current.turns[1]?.content).toBe('Partial'))

    first.unmount()
    await sending

    expect(store.get(conversationKey(c(1))).turns[1]).toMatchObject({ content: 'Partial', state: 'stopped' })
    expect(store.get(conversationKey(c(1))).streaming).toBe(false)
  })

  it('a campaign that reuses a deleted one\'s id starts with an empty conversation', async () => {
    streamChat.mockImplementation(replyWith([{ type: 'token', text: 'ok' }, { type: 'done' }]))
    const store = new ChatStore()
    const { result, rerender } = renderHook(({ campaign }) => useChat(campaign), {
      wrapper: withStore(store),
      initialProps: { campaign: c(3, '2026-12-01T09:00:00.000Z') },
    })
    await sendText(result, 'old secrets')

    // Deleted on another device; a new campaign got id 3.
    rerender({ campaign: c(3, '2026-12-04T12:00:00.000Z') })

    expect(result.current.turns).toEqual([])
    streamChat.mockClear()
    await sendText(result, 'fresh start')
    expect(streamChat.mock.calls[0][1]).toEqual([{ role: 'user', content: 'fresh start' }])
  })
})
