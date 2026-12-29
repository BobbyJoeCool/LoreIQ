// The plugin's calls to the LoreIQ server that answer with the model: the chat (and the campaign's
// latest saved chat), a quick button and Continue here, each reply streamed as JSON Lines. Replies
// use fetch, so they stream; the server's CORS rule lets Obsidian read them.

import type { components } from '../api/schema'
import { readJsonLines } from '../api/ndjson'
import type { GetJson } from '../health'

export type Conversation = components['schemas']['Conversation']
export type Source = components['schemas']['Source']
export type Answer = components['schemas']['Answer']
export type SourceReason = components['schemas']['SourceReason']
type ErrorCode = components['schemas']['ErrorDetail']['code']

export type ChatEvent =
  | { type: 'conversation'; id: number }
  | { type: 'sources'; entries: Source[]; search_note?: string | null; answer?: Answer | null }
  | { type: 'token'; text: string }
  | { type: 'done' }
  | { type: 'error'; code: ErrorCode; message: string }

export type ChatErrorCode =
  | ErrorCode
  | 'campaign_not_found'
  | 'conversation_not_found'
  | 'quick_button_not_found'
  | 'continue_not_offered'
  | 'edit_not_offered'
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
  if (response.status === 404 && code === 'quick_button_not_found') {
    return new ChatError('quick_button_not_found', "LoreIQ doesn't have that quick button any more.")
  }
  if (response.status === 404 && code === 'edit_not_offered') {
    return new ChatError('edit_not_offered', "This campaign's pack doesn't offer suggested edits.")
  }
  if (response.status === 404 && code === 'continue_not_offered') {
    return new ChatError('continue_not_offered', "This campaign's pack doesn't offer Continue here.")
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
export function streamChat(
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
  return streamReply(`${serverUrl}/api/campaigns/${campaignId}/chat`, body, signal, fetchFn)
}

/**
 * A quick button's reply for a note: the button's Prep prompt with Prep's model, and not saved in
 * the Live feed. `input` is the button's one-line context (the selection, if any).
 */
export function streamQuick(
  serverUrl: string,
  campaignId: number,
  button: string,
  input: string,
  focusFile: string | null,
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
): AsyncGenerator<ChatEvent, void, undefined> {
  const body = { input, mode: 'prep', save: false, ...(focusFile ? { focus_file: focusFile } : {}) }
  const url = `${serverUrl}/api/campaigns/${campaignId}/quick/${encodeURIComponent(button)}`
  return streamReply(url, body, signal, fetchFn)
}

/** The next lines of a note, from its text before the cursor. Saved nowhere. */
export function streamContinue(
  serverUrl: string,
  campaignId: number,
  text: string,
  focusFile: string | null,
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
): AsyncGenerator<ChatEvent, void, undefined> {
  const body = { text, ...(focusFile ? { focus_file: focusFile } : {}) }
  return streamReply(`${serverUrl}/api/campaigns/${campaignId}/continue`, body, signal, fetchFn)
}

/**
 * The Co-DM's proposed rewrite of `note` (the whole note or a selection) with `request` made.
 * The server never writes it anywhere: the plugin shows it as a diff.
 */
export function streamSuggestEdit(
  serverUrl: string,
  campaignId: number,
  note: string,
  request: string,
  focusFile: string | null,
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
): AsyncGenerator<ChatEvent, void, undefined> {
  const body = { note, request, ...(focusFile ? { focus_file: focusFile } : {}) }
  return streamReply(`${serverUrl}/api/campaigns/${campaignId}/suggest-edit`, body, signal, fetchFn)
}

/**
 * Ask the Co-DM to fill out a note's open headings and fields (#124), guided by its template's
 * guide: the filled note streams back as tokens, as a suggested edit does. Nothing is saved.
 */
export function streamFillTemplate(
  serverUrl: string,
  campaignId: number,
  fill: { note: string; template: string; guide: string | null; open: string[]; request: string },
  focusFile: string | null,
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
): AsyncGenerator<ChatEvent, void, undefined> {
  const body = {
    note: fill.note,
    template: fill.template,
    guide: fill.guide,
    open: fill.open,
    ...(fill.request.trim() ? { request: fill.request.trim() } : {}),
    ...(focusFile ? { focus_file: focusFile } : {}),
  }
  return streamReply(`${serverUrl}/api/campaigns/${campaignId}/fill-template`, body, signal, fetchFn)
}

/** Post a reply request and yield its events as they arrive (see streamChat). */
async function* streamReply(
  url: string,
  body: unknown,
  signal: AbortSignal,
  fetchFn: typeof fetch,
): AsyncGenerator<ChatEvent, void, undefined> {
  let response: Response
  try {
    response = await fetchFn(url, {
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
