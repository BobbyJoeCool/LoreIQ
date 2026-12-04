import { afterEach, describe, expect, it, vi } from 'vitest'
import { ndjson, streamResponse } from '../test/streams'
import {
  ApiUnreachableError,
  ChatError,
  getStatus,
  streamChat,
  type ChatEvent,
  type ChatMessage,
} from './client'

const messages: ChatMessage[] = [{ role: 'user', content: 'a shady innkeeper' }]

function stubFetch(impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const fetchMock = vi.fn(impl)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function collect(stream: AsyncGenerator<ChatEvent>): Promise<ChatEvent[]> {
  const events: ChatEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

async function failureOf(stream: AsyncGenerator<ChatEvent>): Promise<ChatError> {
  try {
    await collect(stream)
  } catch (error) {
    return error as ChatError
  }
  throw new Error('expected a failure')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('streamChat', () => {
  it('posts the conversation and yields the streamed events', async () => {
    const events: ChatEvent[] = [
      { type: 'token', text: 'Here ' },
      { type: 'token', text: 'are' },
      { type: 'done' },
    ]
    const fetchMock = stubFetch(async () => streamResponse(ndjson(events), { splitAt: [7, 30] }))

    expect(await collect(streamChat(messages))).toEqual(events)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/chat')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(init?.body as string)).toEqual({ messages })
  })

  it('turns a 503 into a ChatError with the API code and message', async () => {
    const body = { detail: { code: 'model_not_found', message: 'The model "x" isn\'t installed.' } }
    stubFetch(async () => Response.json(body, { status: 503 }))

    const error = await failureOf(streamChat(messages))

    expect(error).toBeInstanceOf(ChatError)
    expect(error.code).toBe('model_not_found')
    expect(error.message).toBe('The model "x" isn\'t installed.')
    expect(error.partway).toBe(false)
  })

  it('treats a network failure as the API being unreachable', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch')
    })

    expect((await failureOf(streamChat(messages))).code).toBe('api_unreachable')
  })

  it.each([
    [502, 'api_unreachable'],
    [504, 'api_unreachable'],
    [422, 'invalid_request'],
    [500, 'api_error'],
  ])('maps HTTP %i to %s', async (status, code) => {
    stubFetch(async () => new Response('', { status }))

    expect((await failureOf(streamChat(messages))).code).toBe(code)
  })

  it('treats a 503 without an error body as the API being unreachable', async () => {
    stubFetch(async () => new Response('Service Unavailable', { status: 503 }))

    expect((await failureOf(streamChat(messages))).code).toBe('api_unreachable')
  })

  it('rejects a line that is not a chat event, noting what already arrived', async () => {
    stubFetch(async () => streamResponse(ndjson([{ type: 'token', text: 'a' }, { nope: 1 }])))

    const error = await failureOf(streamChat(messages))

    expect(error.code).toBe('bad_response')
    expect(error.partway).toBe(true)
  })

  it('rejects a stream that ends without done or error, noting what already arrived', async () => {
    stubFetch(async () => streamResponse(ndjson([{ type: 'token', text: 'Here are' }])))

    const error = await failureOf(streamChat(messages))

    expect(error.code).toBe('bad_response')
    expect(error.message).toBe('The reply ended before it finished')
    expect(error.partway).toBe(true)
  })

  it('rejects an empty stream as not partway', async () => {
    stubFetch(async () => streamResponse(''))

    const error = await failureOf(streamChat(messages))

    expect(error.code).toBe('bad_response')
    expect(error.partway).toBe(false)
  })

  it('stops reading after the error event', async () => {
    const events: ChatEvent[] = [
      { type: 'token', text: 'a' },
      { type: 'error', code: 'ollama_error', message: 'boom' },
    ]
    stubFetch(async () => streamResponse(ndjson(events)))

    expect(await collect(streamChat(messages))).toEqual(events)
  })

  it('reports a dropped connection partway through', async () => {
    let pulls = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls++ === 0) {
          controller.enqueue(new TextEncoder().encode(ndjson([{ type: 'token', text: 'a' }])))
        } else {
          controller.error(new TypeError('network error'))
        }
      },
    })
    stubFetch(async () => new Response(body, { status: 200 }))

    const error = await failureOf(streamChat(messages))

    expect(error.code).toBe('api_unreachable')
    expect(error.partway).toBe(true)
  })

  it('lets an abort through unchanged, so the caller can tell Stop from a failure', async () => {
    stubFetch(async (_input, init) => {
      init?.signal?.throwIfAborted()
      return streamResponse('')
    })
    const controller = new AbortController()
    controller.abort()

    await expect(collect(streamChat(messages, controller.signal))).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})

describe('getStatus', () => {
  it('returns the status report', async () => {
    const status = {
      ollama: { reachable: true, url: 'u', chat_model: 'gemma3:12b', model_installed: true },
    }
    stubFetch(async () => Response.json(status))

    expect(await getStatus()).toEqual(status)
  })

  it('throws ApiUnreachableError when the server does not answer', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch')
    })

    await expect(getStatus()).rejects.toBeInstanceOf(ApiUnreachableError)
  })

  it('throws ApiUnreachableError on an error status', async () => {
    stubFetch(async () => new Response('', { status: 502 }))

    await expect(getStatus()).rejects.toBeInstanceOf(ApiUnreachableError)
  })
})
