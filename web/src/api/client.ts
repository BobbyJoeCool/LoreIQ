// The UI's only door to the API. Types come from schema.d.ts, which is
// generated from the API's OpenAPI schema (npm run gen:api), never hand-written.
import { readJsonLines } from './ndjson'
import type { components } from './schema'

type Schemas = components['schemas']

export type Status = Schemas['Status']
export type ChatMessage = Schemas['ChatMessage']
export type ChatEvent = Schemas['TokenEvent'] | Schemas['DoneEvent'] | Schemas['ErrorEvent']

/** Codes from the API, plus the ways the UI itself can fail to get a reply. */
export type ChatErrorCode =
  | Schemas['ErrorDetail']['code']
  | 'api_unreachable'
  | 'api_error'
  | 'invalid_request'
  | 'bad_response'

export class ChatError extends Error {
  readonly code: ChatErrorCode
  /** True when part of the reply had already arrived. */
  readonly partway: boolean

  constructor(code: ChatErrorCode, message: string, partway = false) {
    super(message)
    this.name = 'ChatError'
    this.code = code
    this.partway = partway
  }
}

export class ApiUnreachableError extends Error {
  constructor() {
    super("Can't reach the LoreIQ server.")
    this.name = 'ApiUnreachableError'
  }
}

/** An aborted request (the Stop button). Checked by name: environments can have
 *  more than one DOMException class, so instanceof isn't reliable. */
export function isAbort(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as Error).name === 'AbortError'
}

/** Is Ollama reachable, and is the chat model installed? */
export async function getStatus(signal?: AbortSignal): Promise<Status> {
  let response: Response
  try {
    response = await fetch('/api/status', { signal })
  } catch (error) {
    if (isAbort(error)) throw error
    throw new ApiUnreachableError()
  }
  if (!response.ok) throw new ApiUnreachableError()
  return (await response.json()) as Status
}

const EVENT_TYPES = new Set(['token', 'done', 'error'])

function isChatEvent(value: unknown): value is ChatEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    EVENT_TYPES.has((value as { type?: unknown }).type as string)
  )
}

async function failure(response: Response): Promise<ChatError> {
  if (response.status === 503) {
    const body = (await response.json().catch(() => null)) as Schemas['ErrorResponse'] | null
    if (body?.detail?.code) return new ChatError(body.detail.code, body.detail.message)
    // A 503 without LoreIQ's error body came from something in between.
    return new ChatError('api_unreachable', "Can't reach the LoreIQ server.")
  }
  if (response.status === 422) {
    return new ChatError('invalid_request', 'The message was rejected by the server.')
  }
  if ([502, 504].includes(response.status)) {
    return new ChatError('api_unreachable', "Can't reach the LoreIQ server.")
  }
  return new ChatError('api_error', `The LoreIQ server returned HTTP ${response.status}`)
}

/**
 * Send the conversation and stream the Co-DM's reply as events. Aborting the
 * signal (the Stop button) cancels the request, which stops generation in Ollama.
 */
export async function* streamChat(
  messages: ChatMessage[],
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent, void, undefined> {
  let response: Response
  try {
    response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages }),
      signal,
    })
  } catch (error) {
    if (isAbort(error)) throw error
    throw new ChatError('api_unreachable', "Can't reach the LoreIQ server.")
  }
  if (!response.ok || !response.body) throw await failure(response)

  let received = false
  try {
    for await (const value of readJsonLines(response.body)) {
      if (!isChatEvent(value)) {
        throw new ChatError('bad_response', 'The server sent a reply LoreIQ couldn’t read', received)
      }
      received = true
      yield value
      if (value.type !== 'token') return
    }
  } catch (error) {
    if (isAbort(error) || error instanceof ChatError) throw error
    throw new ChatError('api_unreachable', 'Lost the connection to the LoreIQ server', received)
  }
  // Every reply ends with done or error; a body that just stops was cut short.
  throw new ChatError('bad_response', 'The reply ended before it finished', received)
}
