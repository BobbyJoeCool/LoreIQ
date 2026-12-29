import { describe, expect, it, vi } from 'vitest'
import { ChatError, type ChatEvent, type Conversation } from './api'
import { ChatSession, MAX_MESSAGE_LENGTH, type OpenReply, savedTurns } from './session'

const SOURCES: ChatEvent = {
  type: 'sources',
  entries: [
    {
      id: 1,
      name: 'Borin Ironhand',
      type: 'npc',
      dm_only: false,
      score: 0.03,
      reasons: [{ kind: 'named', via: null }],
      vault_file: 'People/Borin Ironhand.md',
    },
  ],
  search_note: null,
}

/** A reply that yields these events, then throws `end` if given. */
function reply(events: ChatEvent[], end?: unknown): OpenReply & ReturnType<typeof vi.fn> {
  return vi.fn(async function* () {
    for (const event of events) yield event
    if (end) throw end
  })
}

const none = async () => null

async function ready(openReply: OpenReply, latest: () => Promise<Conversation | null> = none) {
  const onFailure = vi.fn()
  const session = new ChatSession(openReply, latest, onFailure)
  await session.load()
  return { session, onFailure }
}

const abort = () => Object.assign(new Error('aborted'), { name: 'AbortError' })

describe('ChatSession', () => {
  it('streams a reply with its sources and keeps the conversation it was saved in', async () => {
    const answer = { provider: 'ollama' as const, via: null, model: 'm', fallback: 'HailIQ is busy.' }
    const open = reply([{ type: 'conversation', id: 7 }, { ...SOURCES, answer }, { type: 'token', text: 'Three ' }, { type: 'token', text: 'ideas.' }, { type: 'done' }])
    const { session } = await ready(open)
    session.setDraft('Who is Borin?')

    await session.send()

    expect(open).toHaveBeenCalledWith(null, 'Who is Borin?', expect.any(AbortSignal))
    expect(session.conversationId).toBe(7)
    expect(session.turns.map((t) => [t.role, t.content, t.state])).toEqual([
      ['user', 'Who is Borin?', 'done'],
      ['assistant', 'Three ideas.', 'done'],
    ])
    expect(session.turns[1].sources?.entries[0].vault_file).toBe('People/Borin Ironhand.md')
    expect(session.turns[1].sources?.answer).toEqual(answer)
    expect(session.draft).toBe('')
    expect(session.streaming).toBe(false)
  })

  it('continues the same conversation with the next message', async () => {
    const open = reply([{ type: 'conversation', id: 7 }, { type: 'token', text: 'ok' }, { type: 'done' }])
    const { session } = await ready(open)
    session.setDraft('one')
    await session.send()
    session.setDraft('two')

    await session.send()

    expect(open.mock.calls[1][0]).toBe(7)
  })

  it('tells listeners as text arrives', async () => {
    const { session } = await ready(reply([{ type: 'token', text: 'a' }, { type: 'token', text: 'b' }, { type: 'done' }]))
    const seen: string[] = []
    session.subscribe(() => seen.push(session.turns.at(-1)?.content ?? ''))
    session.setDraft('hi')

    await session.send()

    expect(seen).toContain('a')
    expect(seen).toContain('ab')
  })

  it('Stop keeps what arrived, marked stopped', async () => {
    let release!: () => void
    const open: OpenReply = async function* (_id, _message, signal) {
      yield { type: 'token', text: 'Half a ' }
      await new Promise<void>((resolve) => (release = resolve))
      if (signal.aborted) throw abort()
    }
    const { session, onFailure } = await ready(open)
    session.setDraft('go')

    const sending = session.send()
    await vi.waitFor(() => expect(session.turns.at(-1)?.content).toBe('Half a '))
    session.stop()
    release()
    await sending

    expect(session.turns.at(-1)?.state).toBe('stopped')
    expect(session.problem).toBeNull()
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('Stop before any text takes the message back into the box', async () => {
    const { session } = await ready(reply([SOURCES], abort()))
    session.setDraft('never mind')

    await session.send()

    expect(session.turns).toEqual([])
    expect(session.draft).toBe('never mind')
    expect(session.conversationId).toBeNull()
  })

  it('a failure before any text puts the message back and says why', async () => {
    const { session, onFailure } = await ready(
      reply([], new ChatError('ollama_unavailable', "Can't reach Ollama.")),
    )
    session.setDraft('hello')

    await session.send()

    expect(session.turns).toEqual([])
    expect(session.draft).toBe('hello')
    expect(session.problem).toEqual({ code: 'ollama_unavailable', message: "Can't reach Ollama.", partway: false })
    expect(onFailure).toHaveBeenCalled()
  })

  it('a message put back goes ahead of a follow-up typed while it was sending', async () => {
    let session!: ChatSession
    const open: OpenReply = async function* () {
      session.setDraft('and the mayor?')
      yield* []
      throw new ChatError('ollama_unavailable', "Can't reach Ollama.")
    }
    session = (await ready(open)).session
    session.setDraft('who rules the port?')

    await session.send()

    expect(session.draft).toBe('who rules the port?\nand the mayor?')
  })

  it('the draft is empty while the reply streams, so a follow-up starts fresh', async () => {
    let during: string | undefined
    let session!: ChatSession
    const open: OpenReply = async function* () {
      during = session.draft
      yield { type: 'done' }
    }
    session = (await ready(open)).session
    session.setDraft('hello')

    await session.send()

    expect(during).toBe('')
    expect(session.draft).toBe('')
  })

  it('a failure partway keeps the text, marked failed', async () => {
    const { session } = await ready(
      reply([{ type: 'token', text: 'Some' }], new ChatError('api_unreachable', 'Lost the connection', true)),
    )
    session.setDraft('hello')

    await session.send()

    expect(session.turns.at(-1)).toMatchObject({ content: 'Some', state: 'failed' })
    expect(session.problem).toMatchObject({ code: 'api_unreachable', partway: true })
  })

  it('an error event marks the reply failed and reports it', async () => {
    const { session, onFailure } = await ready(
      reply([{ type: 'token', text: 'So' }, { type: 'error', code: 'ollama_error', message: 'boom' }]),
    )
    session.setDraft('hello')

    await session.send()

    expect(session.turns.at(-1)?.state).toBe('failed')
    expect(session.problem).toEqual({ code: 'ollama_error', message: 'boom', partway: true })
    expect(onFailure).toHaveBeenCalledOnce()
  })

  it('a failed continuation keeps the conversation it continues', async () => {
    const open = vi
      .fn()
      .mockImplementationOnce(reply([{ type: 'conversation', id: 7 }, { type: 'token', text: 'x' }, { type: 'done' }]))
      .mockImplementationOnce(reply([], new ChatError('ollama_unavailable', 'down')))
    const { session } = await ready(open as unknown as OpenReply)
    session.setDraft('one')
    await session.send()
    session.setDraft('two')

    await session.send()

    expect(session.conversationId).toBe(7)
    expect(session.turns).toHaveLength(2)
  })

  it('sends nothing blank, too long, before loading, or while a reply streams', async () => {
    const open = reply([{ type: 'done' }])
    const session = new ChatSession(open, none)
    session.setDraft('early')
    await session.send()
    expect(open).not.toHaveBeenCalled()

    await session.load()
    for (const text of ['', '   \n', 'x'.repeat(MAX_MESSAGE_LENGTH + 1)]) {
      session.setDraft(text)
      expect(session.canSend()).toBe(false)
      await session.send()
    }
    expect(open).not.toHaveBeenCalled()

    session.setDraft('x'.repeat(MAX_MESSAGE_LENGTH))
    expect(session.canSend()).toBe(true)
  })

  it('New chat clears the panel and starts a new conversation', async () => {
    const open = reply([{ type: 'conversation', id: 7 }, { type: 'token', text: 'x' }, { type: 'done' }])
    const { session } = await ready(open)
    session.setDraft('one')
    await session.send()

    session.newChat()
    session.setDraft('fresh')
    await session.send()

    expect(open.mock.calls[1][0]).toBeNull()
    expect(session.turns.map((t) => t.content)).toEqual(['fresh', 'x'])
  })

  it('opens on the campaign\'s latest chat, labels and sources included', async () => {
    const answer = { provider: 'hailiq' as const, via: 'groq', model: 'groq/small', fallback: null }
    const latest: Conversation = {
      id: 9,
      title: 'Rumors',
      created_at: '',
      updated_at: '',
      client: 'web',
      messages: [
        { id: 1, role: 'user', content: 'full NPC request', label: '🧑 NPC — a smith', state: null, sources: null, created_at: '' },
        {
          id: 2,
          role: 'assistant',
          content: 'Three smiths.',
          state: 'stopped',
          sources: { type: 'sources', entries: [], search_note: 'Ollama is down', answer },
          created_at: '',
        },
      ],
    }
    const { session } = await ready(reply([]), async () => latest)

    expect(session.conversationId).toBe(9)
    expect(session.turns.map((t) => [t.role, t.content, t.state])).toEqual([
      ['user', '🧑 NPC — a smith', 'done'],
      ['assistant', 'Three smiths.', 'stopped'],
    ])
    expect(session.turns[1].sources).toEqual({ entries: [], searchNote: 'Ollama is down', answer })
  })

  it('a history that won\'t load leaves a new chat and says why', async () => {
    const { session } = await ready(reply([]), async () => {
      throw new ChatError('history_unavailable', 'HTTP 500')
    })

    expect(session.loaded).toBe(true)
    expect(session.turns).toEqual([])
    expect(session.problem).toEqual({ code: 'history_unavailable', message: 'HTTP 500', partway: false })
  })

  it('dispose stops a reply and its listeners', async () => {
    const listener = vi.fn()
    let signalSeen!: AbortSignal
    const open: OpenReply = async function* (_id, _message, signal) {
      signalSeen = signal
      yield { type: 'token', text: 'x' }
      await new Promise((resolve) => setTimeout(resolve, 5))
      throw abort()
    }
    const { session } = await ready(open)
    session.subscribe(listener)
    session.setDraft('go')
    const sending = session.send()
    await vi.waitFor(() => expect(signalSeen).toBeDefined())

    session.dispose()
    listener.mockClear()
    await sending

    expect(signalSeen.aborted).toBe(true)
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('savedTurns', () => {
  it('numbers turns with the given ids and shows a typed message as typed', () => {
    let n = 100
    const turns = savedTurns(
      {
        id: 1,
        title: '',
        created_at: '',
        updated_at: '',
        messages: [{ id: 5, role: 'user', content: 'hi', label: null, state: null, sources: null, created_at: '' }],
      },
      () => ++n,
    )
    expect(turns).toEqual([{ id: 101, role: 'user', content: 'hi', state: 'done' }])
  })
})
