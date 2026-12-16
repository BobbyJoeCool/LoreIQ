import { describe, expect, it, vi } from 'vitest'
import {
  ChatError,
  type ChatEvent,
  failure,
  getLatestConversation,
  isAbort,
  streamChat,
  streamFillTemplate,
  streamSuggestEdit,
} from './api'

const SERVER = 'http://127.0.0.1:8000'

function lines(...events: unknown[]): string {
  return events.map((event) => JSON.stringify(event)).join('\n') + '\n'
}

function respond(status: number, body: string | object): typeof fetch {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return vi.fn(async () => new Response(text, { status })) as unknown as typeof fetch
}

async function collect(stream: AsyncGenerator<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = []
  for await (const event of stream) out.push(event)
  return out
}

const signal = () => new AbortController().signal

describe('streamChat', () => {
  it('posts the message to the campaign chat and yields each event', async () => {
    const fetchFn = respond(
      200,
      lines(
        { type: 'conversation', id: 7 },
        { type: 'sources', entries: [], search_note: null },
        { type: 'token', text: 'Hi' },
        { type: 'done' },
      ),
    )

    const events = await collect(streamChat(SERVER, 3, null, 'Hello', null, signal(), fetchFn))

    expect(events.map((e) => e.type)).toEqual(['conversation', 'sources', 'token', 'done'])
    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(url).toBe('http://127.0.0.1:8000/api/campaigns/3/chat')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ conversation_id: null, message: 'Hello', mode: 'prep' })
  })

  it('names the conversation it continues', async () => {
    const fetchFn = respond(200, lines({ type: 'done' }))

    await collect(streamChat(SERVER, 3, 12, 'More', null, signal(), fetchFn))

    const [, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(JSON.parse(init.body).conversation_id).toBe(12)
  })

  it('sends the open note as focus_file when there is one', async () => {
    const fetchFn = respond(200, lines({ type: 'done' }))

    await collect(streamChat(SERVER, 3, null, 'Who rules here?', 'Places/Port Vell.md', signal(), fetchFn))

    const [, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(JSON.parse(init.body).focus_file).toBe('Places/Port Vell.md')
  })

  it('leaves focus_file out when no note goes with the message', async () => {
    const fetchFn = respond(200, lines({ type: 'done' }))

    await collect(streamChat(SERVER, 3, null, 'Hello', null, signal(), fetchFn))

    const [, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(JSON.parse(init.body)).not.toHaveProperty('focus_file')
  })

  it('asks for a suggested edit with the note, the request and the open note', async () => {
    const fetchFn = respond(200, lines({ type: 'done' }))

    await collect(streamSuggestEdit(SERVER, 3, '# Borin\n', 'add a rumor', 'People/Borin.md', signal(), fetchFn))

    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(url).toBe('http://127.0.0.1:8000/api/campaigns/3/suggest-edit')
    expect(JSON.parse(init.body)).toEqual({ note: '# Borin\n', request: 'add a rumor', focus_file: 'People/Borin.md' })
  })

  it('asks to fill out a template with the note, its guide, the open parts and the open note', async () => {
    const fetchFn = respond(200, lines({ type: 'done' }))
    const fill = { note: '### Backstory\n', template: 'Person', guide: 'Backstory: where from', open: ['### Backstory'] }

    await collect(streamFillTemplate(SERVER, 3, { ...fill, request: ' grumpy ' }, 'People/Borin.md', signal(), fetchFn))
    await collect(streamFillTemplate(SERVER, 3, { ...fill, guide: null, request: '  ' }, null, signal(), fetchFn))

    const calls = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls
    expect(calls[0][0]).toBe('http://127.0.0.1:8000/api/campaigns/3/fill-template')
    expect(JSON.parse(calls[0][1].body)).toEqual({ ...fill, request: 'grumpy', focus_file: 'People/Borin.md' })
    expect(JSON.parse(calls[1][1].body)).toEqual({ ...fill, guide: null })
  })

  it('stops at an error event', async () => {
    const events = await collect(
      streamChat(
        SERVER,
        3,
        null,
        'x',
        null,
        signal(),
        respond(200, lines({ type: 'error', code: 'ollama_error', message: 'boom' }, { type: 'token', text: 'late' })),
      ),
    )

    expect(events).toEqual([{ type: 'error', code: 'ollama_error', message: 'boom' }])
  })

  it('throws api_unreachable when nothing answers', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch

    await expect(collect(streamChat(SERVER, 3, null, 'x', null, signal(), fetchFn))).rejects.toMatchObject({
      code: 'api_unreachable',
    })
  })

  it('lets Stop through as an abort', async () => {
    const fetchFn = vi.fn(async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    }) as unknown as typeof fetch

    await expect(collect(streamChat(SERVER, 3, null, 'x', null, signal(), fetchFn))).rejects.toSatisfy(isAbort)
  })

  it('throws bad_response for a stream that ends unfinished, partway after text', async () => {
    const stream = streamChat(SERVER, 3, null, 'x', null, signal(), respond(200, lines({ type: 'token', text: 'Hal' })))

    await expect(collect(stream)).rejects.toMatchObject({ code: 'bad_response', partway: true })
  })

  it('throws bad_response for a line that is not an event', async () => {
    const stream = streamChat(SERVER, 3, null, 'x', null, signal(), respond(200, lines({ hello: 1 })))

    await expect(collect(stream)).rejects.toMatchObject({ code: 'bad_response', partway: false })
  })

  it('turns a 503 from Ollama into its code and message', async () => {
    const stream = streamChat(
      SERVER,
      3,
      null,
      'x',
      null,
      signal(),
      respond(503, { detail: { code: 'model_not_found', message: 'The model "x" is not installed.' } }),
    )

    await expect(collect(stream)).rejects.toMatchObject({
      code: 'model_not_found',
      message: 'The model "x" is not installed.',
    })
  })
})

describe('failure', () => {
  it.each([
    [404, { detail: { code: 'campaign_not_found' } }, 'campaign_not_found'],
    [404, { detail: { code: 'conversation_not_found' } }, 'conversation_not_found'],
    [404, { detail: { code: 'quick_button_not_found' } }, 'quick_button_not_found'],
    [404, { detail: { code: 'continue_not_offered' } }, 'continue_not_offered'],
    [404, { detail: { code: 'edit_not_offered' } }, 'edit_not_offered'],
    [503, '<html>gateway</html>', 'api_unreachable'],
    [422, { detail: [] }, 'invalid_request'],
    [502, '', 'api_unreachable'],
    [500, '', 'api_error'],
  ])('HTTP %i becomes %s', async (status, body, code) => {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    const error = await failure(new Response(text, { status: status as number }))
    expect(error).toBeInstanceOf(ChatError)
    expect(error.code).toBe(code)
  })
})

describe('getLatestConversation', () => {
  it('returns the latest chat, or null', async () => {
    const chat = { id: 4, title: 't', created_at: '', updated_at: '', messages: [] }
    expect(await getLatestConversation(SERVER, 3, async () => ({ status: 200, json: chat }))).toEqual(chat)
    expect(await getLatestConversation(SERVER, 3, async () => ({ status: 200, json: null }))).toBeNull()
  })

  it('calls the campaign\'s latest route', async () => {
    const get = vi.fn(async () => ({ status: 200, json: null }))
    await getLatestConversation(SERVER, 3, get)
    expect(get).toHaveBeenCalledWith('http://127.0.0.1:8000/api/campaigns/3/conversations/latest')
  })

  it('throws history_unavailable with the server\'s message', async () => {
    const get = async () => ({ status: 404, json: { detail: { message: 'No campaign with id 3' } } })
    await expect(getLatestConversation(SERVER, 3, get)).rejects.toMatchObject({
      code: 'history_unavailable',
      message: 'No campaign with id 3',
    })
  })

  it('throws api_unreachable when nothing answers', async () => {
    const get = async () => {
      throw new Error('ECONNREFUSED')
    }
    await expect(getLatestConversation(SERVER, 3, get)).rejects.toMatchObject({ code: 'api_unreachable' })
  })
})
