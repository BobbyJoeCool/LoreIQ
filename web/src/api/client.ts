// The UI's only door to the API. Types come from schema.d.ts, which is
// generated from the API's OpenAPI schema (npm run gen:api), never hand-written.
import { readJsonLines } from './ndjson'
import type { components } from './schema'

type Schemas = components['schemas']

export type Status = Schemas['Status']
export type ChatEvent =
  | Schemas['ConversationEvent']
  | Schemas['SourcesEvent']
  | Schemas['TokenEvent']
  | Schemas['DoneEvent']
  | Schemas['ErrorEvent']
export type Source = Schemas['Source']
export type SourceReason = Schemas['SourceReason']
export type Campaign = Schemas['Campaign']
export type CampaignCreate = Schemas['CampaignCreate']
export type CampaignUpdate = Schemas['CampaignUpdate']
export type CampaignErrorCode = Schemas['CampaignErrorDetail']['code']
export type PackInfo = Schemas['PackInfo']
export type QuickButton = Schemas['QuickButtonInfo']
export type PrepAction = Schemas['PrepActionInfo']
export type PrepStart = Schemas['PrepStart']
export type Recap = Schemas['Recap']
export type LiveCard = Schemas['LiveCard']
export type LiveDay = Schemas['LiveDay']
export type LiveDaySummary = Schemas['LiveDaySummary']
export type LiveCardPage = Schemas['LiveCardPage']
export type Conversation = Schemas['Conversation']
export type ConversationSummary = Schemas['ConversationSummary']
export type SavedMessage = Schemas['SavedMessage']
export type EarlierTurn = Schemas['EarlierTurn']
export type LoreType = Schemas['LoreType']
export type LoreTypeName = LoreType['type']
export type LoreEntry = Schemas['LoreEntry']
export type LoreEntrySummary = Schemas['LoreEntrySummary']
export type LoreEntryCreate = Schemas['LoreEntryCreate']
export type LoreEntryUpdate = Schemas['LoreEntryUpdate']
export type LoreField = Schemas['LoreField']
export type Tag = Schemas['Tag']
export type VaultStatus = Schemas['VaultStatus']
export type VaultSettings = Schemas['VaultSettings']
export type ImportProgress = Schemas['ImportProgress']
export type SearchStatus = Schemas['SearchStatus']
export type ModelSettings = Schemas['ModelSettings']
export type ModeSettings = Schemas['ModeSettings']
export type ModeChange = Schemas['ModeChange']
export type HailIQSettings = Schemas['HailIQSettings']
export type HailIQChange = Schemas['HailIQChange']
export type HailIQState = Schemas['HailIQState']
export type ModelInfo = Schemas['ModelInfo']
export type Answer = Schemas['Answer']
export type SourcesEvent = Schemas['SourcesEvent']
export type MemoryCheck = Schemas['MemoryCheck']
export type AccessInfo = Schemas['AccessInfo']
export type Device = AccessInfo['device']
export type LanInfo = Schemas['LanInfo']
export type OllamaState = Schemas['OllamaState']
export type KeepAlive = ModeSettings['keep_alive']
export type Mode = 'prep' | 'live'
export type LoreFilters = { type?: LoreTypeName; tag?: string; q?: string }

/** Codes from the API, plus the ways the UI itself can fail to get a reply. */
export type ChatErrorCode =
  | Schemas['ErrorDetail']['code']
  | 'campaign_not_found'
  | 'conversation_not_found'
  | 'quick_button_not_found'
  | 'api_unreachable'
  | 'api_error'
  | 'history_unavailable'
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

/** The server answered with an error. `code` is set when LoreIQ sent one of its
 *  error codes (e.g. campaign_name_taken), so the UI can react to it. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string | null

  constructor(status: number, code: string | null, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

/** True when the error is the API's error with this code. */
export function hasCode(error: unknown, code: string): error is ApiError {
  return error instanceof ApiError && error.code === code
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

/** A JSON request to the API. Throws ApiUnreachableError when the server doesn't
 *  answer (or a proxy says it's down), ApiError for any other error status. */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      ...init,
      headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
    })
  } catch (error) {
    if (isAbort(error)) throw error
    throw new ApiUnreachableError()
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { detail?: unknown } | null
    const detail = body?.detail as { code?: unknown; message?: unknown } | undefined
    if (typeof detail?.code === 'string' && typeof detail.message === 'string') {
      throw new ApiError(response.status, detail.code, detail.message)
    }
    // 502–504 without LoreIQ's error body came from something in between.
    if ([502, 503, 504].includes(response.status)) throw new ApiUnreachableError()
    throw new ApiError(response.status, null, `The LoreIQ server returned HTTP ${response.status}`)
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

/** A request with a JSON body. */
const json = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
})

/** Every campaign, most recently opened first. */
export const listCampaigns = () => request<Campaign[]>('/api/campaigns')
/** One campaign, with its lore count. */
export const getCampaign = (id: number) => request<Campaign>(`/api/campaigns/${id}`)
/** Create a campaign. */
export const createCampaign = (body: CampaignCreate) =>
  request<Campaign>('/api/campaigns', json('POST', body))
/** Rename a campaign or change its description. */
export const updateCampaign = (id: number, body: CampaignUpdate) =>
  request<Campaign>(`/api/campaigns/${id}`, json('PATCH', body))
/** Mark a campaign as opened now, so the start page opens it next time. */
export const openCampaign = (id: number) =>
  request<void>(`/api/campaigns/${id}/open`, { method: 'POST' })
/** Delete a campaign and everything in it. */
export const deleteCampaign = (id: number) =>
  request<void>(`/api/campaigns/${id}`, { method: 'DELETE' })
/** Where the campaign downloads as one file (Mac only); the server names the file. */
export const campaignExportUrl = (id: number) => `/api/campaigns/${id}/export`
/** Import an exported file's text as a new campaign (Mac only). */
export const importCampaign = (fileText: string) =>
  request<Campaign>('/api/campaigns/import', { method: 'POST', body: fileText })

/** The active edition pack: its name, lore types and quick buttons. */
export const getPack = () => request<PackInfo>('/api/pack')

/** The API path for a campaign's lore, or one entry of it. */
const lorePath = (campaignId: number, entryId?: number) =>
  `/api/campaigns/${campaignId}/lore${entryId === undefined ? '' : `/${entryId}`}`

/** The campaign's lore entries, filtered by type, tag or search text (blank filters are left out). */
export function listLore(campaignId: number, filters: LoreFilters = {}) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value?.trim()) params.set(key, value.trim())
  }
  const query = params.size ? `?${params}` : ''
  return request<LoreEntrySummary[]>(lorePath(campaignId) + query)
}
/** One lore entry, with its aliases, tags, links and backlinks. */
export const getLore = (campaignId: number, entryId: number) =>
  request<LoreEntry>(lorePath(campaignId, entryId))
/** Create a hand-written lore entry. */
export const createLore = (campaignId: number, body: LoreEntryCreate) =>
  request<LoreEntry>(lorePath(campaignId), json('POST', body))
/** Change a hand-written lore entry. */
export const updateLore = (campaignId: number, entryId: number, body: LoreEntryUpdate) =>
  request<LoreEntry>(lorePath(campaignId, entryId), json('PATCH', body))
/** Delete a hand-written lore entry. */
export const deleteLore = (campaignId: number, entryId: number) =>
  request<void>(lorePath(campaignId, entryId), { method: 'DELETE' })
/** The campaign's tags, for suggestions. */
export const listTags = (campaignId: number) => request<Tag[]>(`/api/campaigns/${campaignId}/tags`)

/** The API path for a campaign's vault. */
const vaultPath = (campaignId: number) => `/api/campaigns/${campaignId}/vault`
/** The campaign's vault: folder, last import, import progress and search index state. */
export const getVault = (campaignId: number) => request<VaultStatus>(vaultPath(campaignId))
/** Set the campaign's vault folder and excludes, which starts an import. */
export const setVault = (campaignId: number, body: VaultSettings) =>
  request<VaultStatus>(vaultPath(campaignId), json('PUT', body))
/** Disconnect the vault, removing its entries. */
export const clearVault = (campaignId: number) =>
  request<VaultStatus>(vaultPath(campaignId), { method: 'DELETE' })
/** Import the vault again now. */
export const rescanVault = (campaignId: number) =>
  request<VaultStatus>(`${vaultPath(campaignId)}/import`, { method: 'POST' })

/** Each mode's model and keep-alive, the installed models, and the memory check. */
export const getModelSettings = () => request<ModelSettings>('/api/model-settings')
/** Change a mode's model, keep-alive, provider or HailIQ alias; a field sent as null goes back to its default. */
export const changeModelSettings = (mode: Mode, change: Partial<ModeChange>) =>
  request<ModelSettings>(`/api/model-settings/${mode}`, json('PUT', change))
/**
 * Change the choices for every HailIQ reply (Mac only).
 *
 * @param change - The fields to change; one sent as null goes back to its default.
 * @returns The whole new settings.
 * @throws ApiError when LoreIQ refuses the change.
 * @throws ApiUnreachableError when LoreIQ can't be reached.
 */
export const changeHailIQ = (change: HailIQChange) =>
  request<ModelSettings>('/api/hailiq-settings', json('PUT', change))
/**
 * Ask whether HailIQ answers, and for its aliases. The server asks HailIQ each time.
 *
 * @returns The state. HailIQ being down or refusing the key is a state, not a throw.
 * @throws ApiError when LoreIQ itself fails.
 * @throws ApiUnreachableError when LoreIQ can't be reached.
 */
export const getHailIQ = () => request<HailIQState>('/api/hailiq')
/** Load a mode's model now, so its first request doesn't wait for it. */
export const warmModel = (mode: Mode) =>
  request<void>(`/api/model-settings/${mode}/warm`, { method: 'POST' })

/** Who's asking: this Mac, a paired device, or an unpaired one (D72). */
export const getAccess = () => request<AccessInfo>('/api/access')
/** The phone address and its pairing QR code (Mac only). */
export const getLan = () => request<LanInfo>('/api/lan')
/** A new pairing token: every paired device has to scan the QR code again (Mac only). */
export const unpairAll = () => request<LanInfo>('/api/lan/unpair', { method: 'POST' })

/** Is Ollama running, did LoreIQ start it, and can LoreIQ start it here (D152)? */
export const getOllama = () => request<OllamaState>('/api/ollama')
/** Start Ollama as LoreIQ's own process; resolves once it answers. */
export const startOllama = () => request<OllamaState>('/api/ollama/start', { method: 'POST' })
/** Stop the Ollama LoreIQ started (Mac only, D153). */
export const stopOllama = () => request<OllamaState>('/api/ollama/stop', { method: 'POST' })

/** The API path for a campaign's Live feed. */
const livePath = (campaignId: number) => `/api/campaigns/${campaignId}/live-cards`
/** A page of the Live feed, newest first; `before` asks for older cards. */
export function listLiveCards(campaignId: number, before?: number) {
  return request<LiveCardPage>(livePath(campaignId) + (before ? `?before=${before}` : ''))
}
/** Clear the Live feed (History keeps the cards). */
export const clearLiveCards = (campaignId: number) =>
  request<void>(livePath(campaignId), { method: 'DELETE' })

const EVENT_TYPES = new Set(['conversation', 'sources', 'token', 'done', 'error'])

/** Whether a parsed line is one of the reply stream's events. */
function isChatEvent(value: unknown): value is ChatEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    EVENT_TYPES.has((value as { type?: unknown }).type as string)
  )
}

/**
 * The ChatError for a reply request the server refused before streaming: a missing campaign, chat
 * or button, Ollama down, or another error.
 */
async function failure(response: Response): Promise<ChatError> {
  if (response.status === 404) {
    const body = (await response.json().catch(() => null)) as { detail?: { code?: string } } | null
    if (body?.detail?.code === 'campaign_not_found') {
      return new ChatError('campaign_not_found', "This campaign doesn't exist any more.")
    }
    if (body?.detail?.code === 'conversation_not_found') {
      return new ChatError('conversation_not_found', 'This chat was deleted. Start a new chat.')
    }
    if (body?.detail?.code === 'quick_button_not_found') {
      return new ChatError('quick_button_not_found', 'That quick button no longer exists.')
    }
  }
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
 * Send a message in a campaign's chat and stream the Co-DM's reply as events.
 * The server holds the conversation: `conversationId` continues a saved one,
 * null starts a new one, and the stream's first event names it. Aborting the
 * signal (the Stop button) cancels the request, which stops generation in Ollama.
 * A new conversation can open with `earlier` turns (Expand on a Live card).
 */
export function streamChat(
  campaignId: number,
  conversationId: number | null,
  message: string,
  signal?: AbortSignal,
  earlier: EarlierTurn[] = [],
): AsyncGenerator<ChatEvent, void, undefined> {
  const body = {
    conversation_id: conversationId,
    message,
    mode: 'prep',
    ...(conversationId === null && earlier.length > 0 && { earlier }),
  }
  return streamReply(`/api/campaigns/${campaignId}/chat`, body, signal)
}

/**
 * Start a new conversation from a quick button, with the DM's optional one-line
 * context. The server sends the button's Prep request and saves the turn under
 * its label ("🧑 NPC — a dwarf smith"); the reply streams as streamChat's does.
 */
export function streamQuickChat(
  campaignId: number,
  button: string,
  input: string,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent, void, undefined> {
  const body = { quick: { button, input }, mode: 'prep' }
  return streamReply(`/api/campaigns/${campaignId}/chat`, body, signal)
}

/**
 * Start a new conversation from a Prep action, with the DM's answers to its form.
 * The server fills the action's template and saves the turn under its label; the
 * reply streams as streamChat's does.
 */
export function streamPrepChat(
  campaignId: number,
  start: PrepStart,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent, void, undefined> {
  return streamReply(`/api/campaigns/${campaignId}/chat`, { prep: start, mode: 'prep' }, signal)
}

/** The campaign's session recaps, oldest first (by name, numbers as numbers). */
export const listRecaps = (campaignId: number) =>
  request<Schemas['RecapList']>(`/api/campaigns/${campaignId}/recaps`).then((list) => list.recaps)

/** The API path for a campaign's saved chats. */
const conversationsPath = (campaignId: number) => `/api/campaigns/${campaignId}/conversations`
/** The campaign's chat with the newest message, which the chat screen continues; null if none. */
export const getLatestConversation = (campaignId: number) =>
  request<Conversation | null>(`${conversationsPath(campaignId)}/latest`)

/** The campaign's saved chats, newest activity first. */
export const listConversations = (campaignId: number) =>
  request<Schemas['ConversationList']>(conversationsPath(campaignId)).then(
    (list) => list.conversations,
  )

/** A saved chat with all its messages. */
export const getConversation = (campaignId: number, conversationId: number) =>
  request<Conversation>(`${conversationsPath(campaignId)}/${conversationId}`)

/** Give a chat the DM's own title (Mac only). */
export const renameConversation = (campaignId: number, conversationId: number, title: string) =>
  request<ConversationSummary>(
    `${conversationsPath(campaignId)}/${conversationId}`,
    json('PATCH', { title }),
  )

/** Delete a chat and its messages (Mac only). */
export const deleteConversation = (campaignId: number, conversationId: number) =>
  request<void>(`${conversationsPath(campaignId)}/${conversationId}`, { method: 'DELETE' })

/** The campaign's days of Live play, newest activity first. Listing them has the
 *  server title finished days in the background. */
export const listLiveDays = (campaignId: number) =>
  request<Schemas['LiveDayList']>(`/api/campaigns/${campaignId}/live-days`).then((list) => list.days)

/** A day of Live play with its cards. */
export const getLiveDay = (campaignId: number, dayId: number) =>
  request<LiveDay>(`/api/campaigns/${campaignId}/live-days/${dayId}`)

/** Give a Live day the DM's own title (Mac only). */
export const renameLiveDay = (campaignId: number, dayId: number, title: string) =>
  request<LiveDaySummary>(`/api/campaigns/${campaignId}/live-days/${dayId}`, json('PATCH', { title }))

/** Delete a Live day and its cards, those on the Live screen included (Mac only). */
export const deleteLiveDay = (campaignId: number, dayId: number) =>
  request<void>(`/api/campaigns/${campaignId}/live-days/${dayId}`, { method: 'DELETE' })

/**
 * Tap a quick button and stream its reply, as streamChat does. The server saves
 * the reply as a Live card when the stream ends (finished, or stopped by abort).
 */
export function streamQuick(
  campaignId: number,
  button: string,
  input: string,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent, void, undefined> {
  const path = `/api/campaigns/${campaignId}/quick/${encodeURIComponent(button)}`
  return streamReply(path, { input, mode: 'live' }, signal)
}

/**
 * Post a reply request and yield its events as they arrive. A refused request, a dropped connection
 * or a stream that ends unfinished throws a ChatError.
 */
async function* streamReply(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): AsyncGenerator<ChatEvent, void, undefined> {
  let response: Response
  try {
    response = await fetch(path, {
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
        throw new ChatError('bad_response', 'The server sent a reply LoreIQ couldn’t read', received)
      }
      // "Partway" means some of the reply's text arrived, not just its sources.
      if (value.type === 'token') received = true
      yield value
      if (value.type === 'done' || value.type === 'error') return
    }
  } catch (error) {
    if (isAbort(error) || error instanceof ChatError) throw error
    throw new ChatError('api_unreachable', 'Lost the connection to the LoreIQ server', received)
  }
  // Every reply ends with done or error; a body that just stops was cut short.
  throw new ChatError('bad_response', 'The reply ended before it finished', received)
}
