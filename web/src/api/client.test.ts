// Unit tests for the API client: streamed chats and Live taps, and their errors.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ndjson, streamResponse } from '../test/streams'
import {
  ApiError,
  ApiUnreachableError,
  ChatError,
  createCampaign,
  deleteCampaign,
  getCampaign,
  getStatus,
  hasCode,
  listCampaigns,
  openCampaign,
  updateCampaign,
  streamChat,
  type ChatEvent,
} from './client'

const message = 'a shady innkeeper'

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

    expect(await collect(streamChat(7, null, message))).toEqual(events)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/campaigns/7/chat')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(init?.body as string)).toEqual({ conversation_id: null, message, mode: 'prep' })
  })

  it('names the conversation it continues, and yields the event naming it', async () => {
    const events: ChatEvent[] = [{ type: 'conversation', id: 12 }, { type: 'done' }]
    const fetchMock = stubFetch(async () => streamResponse(ndjson(events)))

    expect(await collect(streamChat(7, 12, message))).toEqual(events)
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({ conversation_id: 12 })
  })

  it('turns a 404 for a deleted conversation into a ChatError', async () => {
    const body = { detail: { code: 'conversation_not_found', message: "There's no conversation 12 here." } }
    stubFetch(async () => Response.json(body, { status: 404 }))

    const error = await failureOf(streamChat(7, 12, message))

    expect(error.code).toBe('conversation_not_found')
  })

  it('turns a 503 into a ChatError with the API code and message', async () => {
    const body = { detail: { code: 'model_not_found', message: 'The model "x" isn\'t installed.' } }
    stubFetch(async () => Response.json(body, { status: 503 }))

    const error = await failureOf(streamChat(7, null, message))

    expect(error).toBeInstanceOf(ChatError)
    expect(error.code).toBe('model_not_found')
    expect(error.message).toBe('The model "x" isn\'t installed.')
    expect(error.partway).toBe(false)
  })

  it("reports a deleted campaign as campaign_not_found", async () => {
    stubFetch(async () =>
      Response.json(
        { detail: { code: 'campaign_not_found', message: "That campaign doesn't exist." } },
        { status: 404 },
      ),
    )

    const error = await failureOf(streamChat(7, null, message))

    expect(error.code).toBe('campaign_not_found')
    expect(error.message).toBe("This campaign doesn't exist any more.")
  })

  it('treats a 404 without that code as an API error', async () => {
    stubFetch(async () => new Response('nope', { status: 404 }))

    expect((await failureOf(streamChat(7, null, message))).code).toBe('api_error')
  })

  it('treats a network failure as the API being unreachable', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch')
    })

    expect((await failureOf(streamChat(7, null, message))).code).toBe('api_unreachable')
  })

  it.each([
    [502, 'api_unreachable'],
    [504, 'api_unreachable'],
    [422, 'invalid_request'],
    [500, 'api_error'],
  ])('maps HTTP %i to %s', async (status, code) => {
    stubFetch(async () => new Response('', { status }))

    expect((await failureOf(streamChat(7, null, message))).code).toBe(code)
  })

  it('treats a 503 without an error body as the API being unreachable', async () => {
    stubFetch(async () => new Response('Service Unavailable', { status: 503 }))

    expect((await failureOf(streamChat(7, null, message))).code).toBe('api_unreachable')
  })

  it('rejects a line that is not a chat event, noting what already arrived', async () => {
    stubFetch(async () => streamResponse(ndjson([{ type: 'token', text: 'a' }, { nope: 1 }])))

    const error = await failureOf(streamChat(7, null, message))

    expect(error.code).toBe('bad_response')
    expect(error.partway).toBe(true)
  })

  it('rejects a stream that ends without done or error, noting what already arrived', async () => {
    stubFetch(async () => streamResponse(ndjson([{ type: 'token', text: 'Here are' }])))

    const error = await failureOf(streamChat(7, null, message))

    expect(error.code).toBe('bad_response')
    expect(error.message).toBe('The reply ended before it finished')
    expect(error.partway).toBe(true)
  })

  it('reads on past the sources event to the reply', async () => {
    const events: ChatEvent[] = [
      { type: 'sources', entries: [], search_note: null },
      { type: 'token', text: 'Hi' },
      { type: 'done' },
    ]
    stubFetch(async () => streamResponse(ndjson(events)))

    expect(await collect(streamChat(7, null, message))).toEqual(events)
  })

  it('counts a stream cut off after its sources as not partway', async () => {
    stubFetch(async () => streamResponse(ndjson([{ type: 'sources', entries: [], search_note: null }])))

    const error = await failureOf(streamChat(7, null, message))

    expect(error.code).toBe('bad_response')
    expect(error.partway).toBe(false)
  })

  it('rejects an empty stream as not partway', async () => {
    stubFetch(async () => streamResponse(''))

    const error = await failureOf(streamChat(7, null, message))

    expect(error.code).toBe('bad_response')
    expect(error.partway).toBe(false)
  })

  it('stops reading after the error event', async () => {
    const events: ChatEvent[] = [
      { type: 'token', text: 'a' },
      { type: 'error', code: 'ollama_error', message: 'boom' },
    ]
    stubFetch(async () => streamResponse(ndjson(events)))

    expect(await collect(streamChat(7, null, message))).toEqual(events)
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

    const error = await failureOf(streamChat(7, null, message))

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

    await expect(collect(streamChat(7, null, message, controller.signal))).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})

describe('getStatus', () => {
  it('returns the status report', async () => {
    const status = {
      ollama: {
        reachable: true,
        url: 'u',
        chat_model: 'gemma3:12b',
        model_installed: true,
        embed_model: 'nomic-embed-text',
        embed_model_installed: true,
      },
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

describe('campaign requests', () => {
  const body = { id: 1, name: 'Zaonus' }

  it('sends each call to its route, with JSON bodies', async () => {
    const fetchMock = stubFetch(async (input) =>
      String(input).endsWith('/open') || fetchMock.mock.calls.length === 6
        ? new Response(null, { status: 204 })
        : Response.json(body),
    )

    await listCampaigns()
    await getCampaign(1)
    await createCampaign({ name: 'Zaonus' })
    await updateCampaign(1, { description: 'A world' })
    expect(await openCampaign(1)).toBeUndefined()
    expect(await deleteCampaign(1)).toBeUndefined()

    const calls = fetchMock.mock.calls.map(([input, init]) => [input, init?.method ?? 'GET', init?.body])
    expect(calls).toEqual([
      ['/api/campaigns', 'GET', undefined],
      ['/api/campaigns/1', 'GET', undefined],
      ['/api/campaigns', 'POST', '{"name":"Zaonus"}'],
      ['/api/campaigns/1', 'PATCH', '{"description":"A world"}'],
      ['/api/campaigns/1/open', 'POST', undefined],
      ['/api/campaigns/1', 'DELETE', undefined],
    ])
    expect(fetchMock.mock.calls[2][1]?.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(fetchMock.mock.calls[0][1]?.headers).toBeUndefined()
  })

  it('returns the parsed body', async () => {
    stubFetch(async () => Response.json([body]))

    expect(await listCampaigns()).toEqual([body])
  })

  it("turns LoreIQ's error body into an ApiError with its code", async () => {
    stubFetch(async () =>
      Response.json(
        { detail: { code: 'campaign_name_taken', message: 'A campaign called "Zaonus" already exists.' } },
        { status: 409 },
      ),
    )

    const error = await createCampaign({ name: 'Zaonus' }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 409, code: 'campaign_name_taken' })
    expect((error as Error).message).toBe('A campaign called "Zaonus" already exists.')
    expect(hasCode(error, 'campaign_name_taken')).toBe(true)
    expect(hasCode(error, 'campaign_not_found')).toBe(false)
  })

  it('gives an ApiError without a code for other error bodies', async () => {
    stubFetch(async () => Response.json({ detail: [{ msg: 'too long' }] }, { status: 422 }))

    const error = await createCampaign({ name: 'x' }).catch((caught: unknown) => caught)

    expect(error).toMatchObject({ status: 422, code: null })
    expect((error as Error).message).toBe('The LoreIQ server returned HTTP 422')
  })

  it('gives an ApiError for a 500 that is not JSON', async () => {
    stubFetch(async () => new Response('boom', { status: 500 }))

    await expect(listCampaigns()).rejects.toMatchObject({ status: 500, code: null })
  })

  it.each([502, 503, 504])('treats a bare %i from a proxy as the server being unreachable', async (status) => {
    stubFetch(async () => new Response('Bad gateway', { status }))

    await expect(listCampaigns()).rejects.toBeInstanceOf(ApiUnreachableError)
  })

  it('treats a network failure as the server being unreachable', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch')
    })

    await expect(listCampaigns()).rejects.toBeInstanceOf(ApiUnreachableError)
  })

  it('passes an abort through untouched', async () => {
    stubFetch(async () => {
      throw new DOMException('aborted', 'AbortError')
    })

    await expect(listCampaigns()).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('hasCode is false for anything that is not an ApiError', () => {
    expect(hasCode(new Error('x'), 'campaign_not_found')).toBe(false)
    expect(hasCode(null, 'campaign_not_found')).toBe(false)
  })
})
