// The chat's calls to the LoreIQ server: the campaign's latest saved chat, and a reply streamed as
// JSON Lines. Replies use fetch, so they stream; the server's CORS rule lets Obsidian read them.

import type { components } from '../api/schema'
import { readJsonLines } from '../api/ndjson'
import type { GetJson } from '../health'

export type Conversation = components['schemas']['Conversation']
export type Source = components['schemas']['Source']
export type SourceReason = components['schemas']['SourceReason']
type ErrorCode = components['schemas']['ErrorDetail']['code']

export type ChatEvent =
  | { type: 'conversation'; id: number }
  | { type: 'sources'; entries: Source[]; search_note?: string | null }
  | { type: 'token'; text: string }
  | { type: 'done' }
  | { type: 'error'; code: ErrorCode; message: string }

export type ChatErrorCode =
  | ErrorCode
  | 'campaign_not_found'
  | 'conversation_not_found'
  | 'api_unreachable'
  | 'api_error'
  | 'history_unavailable'
  | 'invalid_request'
  | 'bad_response'

export class ChatError extends Error {
  readonly code: ChatErrorCode
  /** True when part of the reply's text had already arrived. */
  readonly partway: boolean

  constructor(code: ChatErrorCode, message: string, partway = false) {
    super(message)
    this.name = 'ChatError'
    this.code = code
    this.partway = partway
  }
}

/** An aborted request (Stop). Checked by name: instanceof DOMException isn't reliable. */
export function isAbort(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as Error).name === 'AbortError'
}

const EVENT_TYPES = new Set(['conversation', 'sources', 'token', 'done', 'error'])

function isChatEvent(value: unknown): value is ChatEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    EVENT_TYPES.has((value as { type?: unknown }).type as string)
  )
}

/** The ChatError for a request the server refused before streaming. */
export async function failure(response: Response): Promise<ChatError> {
  const body = (await response.json().catch(() => null)) as {
    detail?: { code?: string; message?: string }
  } | null
  const code = body?.detail?.code
  if (response.status === 404 && code === 'campaign_not_found') {
    return new ChatError('campaign_not_found', "This campaign doesn't exist any more.")
  }
  if (response.status === 404 && code === 'conversation_not_found') {
    return new ChatError('conversation_not_found', 'This chat was deleted. Start a new chat.')
  }
  if (response.status === 503) {
    if (code && body?.detail?.message) {
      return new ChatError(code as ErrorCode, body.detail.message)
    }
    return new ChatError('api_unreachable', "Can't reach the LoreIQ server.")
  }
  if (response.status === 422) {
    return new ChatError('invalid_request', 'The message was rejected by the server.')
  }
  if (response.status === 502 || response.status === 504) {
    return new ChatError('api_unreachable', "Can't reach the LoreIQ server.")
  }
  return new ChatError('api_error', `The LoreIQ server returned HTTP ${response.status}.`)
}

/**
 * Send a message and yield the reply's events as they arrive: the conversation it's saved in, its
 * sources, its text, and done or error. A refused request, a dropped connection or a stream that
 * ends unfinished throws a ChatError; Stop (the signal) throws an AbortError. `focusFile`, the open
 * note's vault path, goes with the message when there is one, so the server ranks that note first.
 */
export async function* streamChat(
  serverUrl: string,
  campaignId: number,
  conversationId: number | null,
  message: string,
  focusFile: string | null,
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
): AsyncGenerator<ChatEvent, void, undefined> {
  const body = {
    conversation_id: conversationId,
    message,
    mode: 'prep',
    ...(focusFile ? { focus_file: focusFile } : {}),
  }
  let response: Response
  try {
    response = await fetchFn(`${serverUrl}/api/campaigns/${campaignId}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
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
        throw new ChatError('bad_response', "The server sent a reply LoreIQ couldn't read", received)
      }
      if (value.type === 'token') received = true
      yield value
      if (value.type === 'done' || value.type === 'error') return
    }
  } catch (error) {
    if (isAbort(error) || error instanceof ChatError) throw error
    throw new ChatError('api_unreachable', 'Lost the connection to the LoreIQ server', received)
  }
  throw new ChatError('bad_response', 'The reply ended before it finished', received)
}

/** The campaign's chat with the newest message, which the panel continues; null if none. */
export async function getLatestConversation(
  serverUrl: string,
  campaignId: number,
  get: GetJson,
): Promise<Conversation | null> {
  let response: { status: number; json: unknown }
  try {
    response = await get(`${serverUrl}/api/campaigns/${campaignId}/conversations/latest`)
  } catch {
    throw new ChatError('api_unreachable', "Can't reach the LoreIQ server.")
  }
  if (response.status !== 200) {
    const detail = (response.json as { detail?: { message?: unknown } } | null)?.detail
    const message =
      typeof detail?.message === 'string' ? detail.message : `HTTP ${response.status}`
    throw new ChatError('history_unavailable', message)
  }
  return response.json as Conversation | null
}
