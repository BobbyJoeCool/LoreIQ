// Unit tests for useChat: sending, streaming the reply, sources, stopping and failures.
import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatError, type ChatEvent, type Conversation } from '../api/client'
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
const getLatestConversation = vi.hoisted(() => vi.fn())

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  streamChat,
  getLatestConversation,
}))

/** A fake stream: yields the events, then optionally throws. */
function replyWith(events: ChatEvent[], error?: unknown) {
  return async function* (
    _campaignId: number,
    _conversationId: number | null,
    _message: string,
    signal?: AbortSignal,
  ) {
    for (const event of events) {
      signal?.throwIfAborted()
      yield event
    }
    if (error) throw error
  }
}

/** Wait for the campaign's last chat to load, as the screen does before sending. */
async function loaded(result: { current: ReturnType<typeof useChat> }) {
  await waitFor(() => expect(result.current.loaded).toBe(true))
}

async function sendText(result: { current: ReturnType<typeof useChat> }, text: string) {
  await loaded(result)
  act(() => result.current.setDraft(text))
  await act(() => result.current.send())
}

beforeEach(() => {
  streamChat.mockReset()
  getLatestConversation.mockReset()
  getLatestConversation.mockResolvedValue(null)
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

  it('keeps the sources the reply was given, and who wrote it, on its turn', async () => {
    const answer = { provider: 'ollama' as const, via: null, model: 'm', fallback: 'HailIQ is busy.' }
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
        { type: 'sources', entries: [borin], search_note: "Can't reach Ollama.", answer },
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
      answer,
    })
  })

  it('sends only the new message, in the conversation the server named', async () => {
    streamChat.mockImplementation(
      replyWith([{ type: 'conversation', id: 9 }, { type: 'token', text: 'one' }, { type: 'done' }]),
    )
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await sendText(result, 'first')
    await sendText(result, 'second')

    expect(streamChat.mock.calls[0].slice(0, 3)).toEqual([1, null, 'first'])
    expect(streamChat.mock.calls[1].slice(0, 3)).toEqual([1, 9, 'second'])
    expect(result.current.conversationId).toBe(9)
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

  it('a reply that failed partway stays in the same conversation', async () => {
    streamChat
      .mockImplementationOnce(
        replyWith([
          { type: 'conversation', id: 4 },
          { type: 'token', text: 'Half' },
          { type: 'error', code: 'ollama_error', message: 'x' },
        ]),
      )
      .mockImplementationOnce(replyWith([{ type: 'done' }]))
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await sendText(result, 'first')
    await sendText(result, 'again')

    expect(streamChat.mock.calls[1].slice(1, 3)).toEqual([4, 'again'])
  })

  it('Stop keeps what arrived and marks it stopped', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    streamChat.mockImplementation(async function* (
      _campaignId: number,
      _conversationId: number | null,
      _message: string,
      signal: AbortSignal,
    ) {
      yield { type: 'token', text: 'Partial' } as ChatEvent
      await gate
      signal.throwIfAborted()
      yield { type: 'done' } as ChatEvent
    })
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })
    await loaded(result)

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

  it('Stop before anything arrived puts the message back in the box (D127)', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    streamChat.mockImplementation(async function* (
      _campaignId: number,
      _conversationId: number | null,
      _message: string,
      signal: AbortSignal,
    ) {
      await gate
      signal.throwIfAborted()
      yield { type: 'done' } as ChatEvent
    })
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })
    await loaded(result)

    act(() => result.current.setDraft('go'))
    let sending!: Promise<void>
    act(() => {
      sending = result.current.send()
    })
    act(() => result.current.stop())
    release()
    await act(() => sending)

    expect(result.current.turns).toEqual([])
    expect(result.current.draft).toBe('go')
    expect(result.current.problem).toBeNull()
  })

  it('a new chat stopped before any text forgets the conversation the server dropped', async () => {
    streamChat.mockImplementationOnce(async function* (
      _campaignId: number,
      _conversationId: number | null,
      _message: string,
      given: AbortSignal,
    ) {
      yield { type: 'conversation', id: 7 } as ChatEvent
      await new Promise((resolve) => given.addEventListener('abort', resolve))
      given.throwIfAborted()
    })
    streamChat.mockImplementationOnce(replyWith([{ type: 'done' }]))
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })
    await loaded(result)
    act(() => result.current.setDraft('go'))
    let sending!: Promise<void>
    act(() => {
      sending = result.current.send()
    })
    await waitFor(() => expect(result.current.conversationId).toBe(7))

    act(() => result.current.stop())
    await act(() => sending)

    expect(result.current.conversationId).toBeNull()
    await sendText(result, 'again')
    expect(streamChat.mock.calls[1].slice(1, 3)).toEqual([null, 'again'])
  })

  it('a new chat that fails before any text forgets the conversation the server dropped', async () => {
    streamChat
      .mockImplementationOnce(
        replyWith([{ type: 'conversation', id: 7 }], new ChatError('ollama_error', 'boom')),
      )
      .mockImplementationOnce(replyWith([{ type: 'done' }]))
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await sendText(result, 'first')

    expect(result.current.conversationId).toBeNull()
    expect(result.current.draft).toBe('first')
    await sendText(result, 'first')
    expect(streamChat.mock.calls[1][1]).toBeNull()
  })

  it('an early Stop in a saved conversation keeps that conversation', async () => {
    streamChat
      .mockImplementationOnce(replyWith([{ type: 'conversation', id: 4 }, { type: 'token', text: 'ok' }, { type: 'done' }]))
      .mockImplementationOnce(async function* (
        _campaignId: number,
        _conversationId: number | null,
        _message: string,
        given: AbortSignal,
      ) {
        await new Promise((resolve) => given.addEventListener('abort', resolve))
        given.throwIfAborted()
        yield { type: 'done' } as ChatEvent
      })
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })
    await sendText(result, 'first')
    act(() => result.current.setDraft('second'))
    let sending!: Promise<void>
    act(() => {
      sending = result.current.send()
    })

    act(() => result.current.stop())
    await act(() => sending)

    expect(result.current.conversationId).toBe(4)
    expect(result.current.turns.map((turn) => turn.content)).toEqual(['first', 'ok'])
    expect(result.current.draft).toBe('second')
  })

  it('leaving the screen mid-reply cancels the request', async () => {
    let signal!: AbortSignal
    streamChat.mockImplementation(async function* (
      _campaignId: number,
      _conversationId: number | null,
      _message: string,
      given: AbortSignal,
    ) {
      signal = given
      yield { type: 'token', text: 'Partial' } as ChatEvent
      await new Promise((resolve) => given.addEventListener('abort', resolve))
      given.throwIfAborted()
    })
    const { result, unmount } = renderHook(() => useChat(c(1)), { wrapper: withStore() })
    await loaded(result)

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
      _conversationId: number | null,
      _message: string,
      given: AbortSignal,
    ) {
      yield { type: 'token', text: 'Partial' } as ChatEvent
      await new Promise((resolve) => given.addEventListener('abort', resolve))
      given.throwIfAborted()
    })
    const store = new ChatStore()
    const first = renderHook(() => useChat(c(1)), { wrapper: withStore(store) })
    await loaded(first.result)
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
    expect(streamChat.mock.calls[0].slice(1, 3)).toEqual([null, 'fresh start'])
  })
  it("opens on the campaign's latest saved chat and continues it", async () => {
    const answer = { provider: 'hailiq' as const, via: 'groq', model: 'groq/small', fallback: null }
    getLatestConversation.mockResolvedValue(
      savedChat(5, [
        { role: 'user', content: 'an NPC', state: null, sources: null },
        {
          role: 'assistant',
          content: 'Mara the smith',
          state: 'done',
          sources: { type: 'sources', entries: [], search_note: 'Embedding.' },
        },
        { role: 'user', content: 'older', state: null, sources: null },
        {
          role: 'assistant',
          content: 'Half',
          state: 'failed',
          sources: { type: 'sources', entries: [], search_note: null, answer },
        },
      ]),
    )
    streamChat.mockImplementation(replyWith([{ type: 'done' }]))
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await loaded(result)

    expect(getLatestConversation).toHaveBeenCalledWith(1)
    expect(result.current.turns.map(({ role, content, state }) => [role, content, state])).toEqual([
      ['user', 'an NPC', 'done'],
      ['assistant', 'Mara the smith', 'done'],
      ['user', 'older', 'done'],
      ['assistant', 'Half', 'failed'],
    ])
    // The first was saved before v1.2, which didn't say who wrote it.
    expect(result.current.turns[1].sources).toEqual({ entries: [], searchNote: 'Embedding.', answer: null })
    expect(result.current.turns[3].sources?.answer).toEqual(answer)
    await sendText(result, 'again')
    expect(streamChat.mock.calls[0].slice(1, 3)).toEqual([5, 'again'])
  })

  it('a campaign with no saved chat opens empty', async () => {
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await loaded(result)

    expect(result.current.turns).toEqual([])
    expect(result.current.conversationId).toBeNull()
  })

  it('sending waits for the last chat to load', async () => {
    getLatestConversation.mockReturnValue(new Promise(() => {}))
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    act(() => result.current.setDraft('too soon'))
    await act(() => result.current.send())

    expect(streamChat).not.toHaveBeenCalled()
    expect(result.current.draft).toBe('too soon')
  })

  it('a chat that fails to load says so, and the next message starts a new chat', async () => {
    getLatestConversation.mockRejectedValue(new Error('HTTP 500'))
    streamChat.mockImplementation(replyWith([{ type: 'done' }]))
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })

    await loaded(result)

    expect(result.current.problem).toEqual({ code: 'history_unavailable', message: 'HTTP 500', partway: false })
    await sendText(result, 'hi')
    expect(streamChat.mock.calls[0][1]).toBeNull()
  })

  it("loads a campaign's chat once, not on every visit", async () => {
    const store = new ChatStore()
    const first = renderHook(() => useChat(c(1)), { wrapper: withStore(store) })
    await loaded(first.result)
    first.unmount()

    const again = renderHook(() => useChat(c(1)), { wrapper: withStore(store) })
    await loaded(again.result)

    expect(getLatestConversation).toHaveBeenCalledOnce()
  })

  it("a chat started elsewhere (Expand) isn't replaced by the saved one arriving late", async () => {
    let resolve!: (value: Conversation) => void
    getLatestConversation.mockReturnValue(new Promise((done) => (resolve = done)))
    const store = new ChatStore()
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore(store) })

    act(() => store.dispatch(conversationKey(c(1)), { type: 'seed', turns: [], draft: 'Expand option 2' }))
    await act(async () => resolve(savedChat(5, [{ role: 'user', content: 'old', state: null, sources: null }])))

    expect(result.current.conversationId).toBeNull()
    expect(result.current.turns.map((turn) => turn.content)).not.toContain('old')
  })

  it('New chat starts a fresh conversation', async () => {
    streamChat.mockImplementation(
      replyWith([{ type: 'conversation', id: 9 }, { type: 'token', text: 'ok' }, { type: 'done' }]),
    )
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })
    await sendText(result, 'first')

    act(() => result.current.newChat())

    expect(result.current.turns).toEqual([])
    expect(result.current.conversationId).toBeNull()
    await sendText(result, 'second')
    expect(streamChat.mock.calls[1].slice(1, 3)).toEqual([null, 'second'])
  })

  it('New chat does nothing while a reply streams', async () => {
    streamChat.mockImplementation(async function* (
      _campaignId: number,
      _conversationId: number | null,
      _message: string,
      given: AbortSignal,
    ) {
      yield { type: 'token', text: 'Partial' } as ChatEvent
      await new Promise((resolve) => given.addEventListener('abort', resolve))
      given.throwIfAborted()
    })
    const { result } = renderHook(() => useChat(c(1)), { wrapper: withStore() })
    await loaded(result)
    act(() => result.current.setDraft('go'))
    let sending!: Promise<void>
    act(() => {
      sending = result.current.send()
    })
    await waitFor(() => expect(result.current.turns[1]?.content).toBe('Partial'))

    act(() => result.current.newChat())

    expect(result.current.turns).toHaveLength(2)
    act(() => result.current.stop())
    await act(() => sending)
  })
})

type SavedTurn = Pick<Conversation['messages'][number], 'role' | 'content' | 'state' | 'sources'>

/** A saved conversation, as GET .../conversations/latest returns it. */
function savedChat(id: number, messages: SavedTurn[]): Conversation {
  const at = '2026-12-06T10:00:00.000Z'
  return {
    id,
    title: 'Saved',
    created_at: at,
    updated_at: at,
    messages: messages.map((message, index) => ({ id: index + 1, created_at: at, ...message })),
  }
}
