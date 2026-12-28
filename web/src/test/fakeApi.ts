// A stand-in for the LoreIQ API in unit tests: fetch is stubbed with an
// in-memory campaigns store that behaves like the real routes.
import { vi } from 'vitest'
import type {
  HailIQState,
  Campaign,
  Conversation,
  Device,
  ImportProgress,
  LiveCard,
  LiveDay,
  LoreEntry,
  LoreType,
  LanInfo,
  OllamaState,
  ModelSettings,
  PrepAction,
  QuickButton,
  VaultStatus,
} from '../api/client'

type Call = { method: string; path: string; body: unknown }

/** An API error response, shaped like the server's. */
const error = (status: number, code: string, message: string) =>
  Response.json({ detail: { code, message } }, { status })

/** A campaign for a test, with the given fields over plain defaults. */
export function campaign(id: number, name: string, extra: Partial<Campaign> = {}): Campaign {
  const at = '2026-12-04T10:00:00.000Z'
  return {
    id,
    name,
    description: '',
    created_at: at,
    updated_at: at,
    last_opened_at: null,
    lore_count: 0,
    ...extra,
  }
}

export const loreTypes: LoreType[] = [
  { type: 'npc', label: 'NPC', suggested_fields: ['Race', 'Occupation'] },
  { type: 'location', label: 'Location', suggested_fields: ['Region'] },
  { type: 'faction', label: 'Faction', suggested_fields: [] },
]

/** A lore entry for a test, with the given fields over plain defaults. */
export function entry(id: number, campaignId: number, name: string, extra: Partial<LoreEntry> = {}): LoreEntry {
  const at = '2026-12-04T10:00:00.000Z'
  return {
    id,
    campaign_id: campaignId,
    type: 'npc',
    name,
    body: '',
    aliases: [],
    tags: [],
    fields: [],
    dm_only: false,
    source: 'manual',
    vault_file: null,
    file_modified_at: null,
    also_in_vault: false,
    link_aliases: [],
    links: [],
    backlinks: [],
    created_at: at,
    updated_at: at,
    ...extra,
  }
}

/** A campaign's vault status before a vault is connected. */
export function noVault(): VaultStatus {
  return {
    path: null,
    excludes: [],
    entry_count: 0,
    last_import: null,
    progress: null,
    can_change: true,
    search: { chunks: 0, embedded: 0, state: 'ready', problem: null },
  }
}

/** An import's progress; `running` by default, just started. */
export function progress(extra: Partial<ImportProgress> = {}): ImportProgress {
  return {
    state: 'running',
    phase: 'reading',
    started_at: '2026-12-04T10:00:00.000Z',
    finished_at: null,
    total: 0,
    read: 0,
    added: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    warnings: [],
    skipped: [],
    waiting: [],
    downloading: 0,
    error: null,
    ...extra,
  }
}

/** A path the fake treats as not being a folder. */
export const MISSING_FOLDER = '/nowhere'

export const quickButtons: QuickButton[] = [
  { id: 'npc', label: 'NPC', icon: '🧑' },
  { id: 'tavern', label: 'Tavern', icon: '🍺' },
  { id: 'name', label: 'Name', icon: '🏷️' },
]

export const prepActions: PrepAction[] = [
  {
    id: 'consequences',
    label: 'Consequences',
    icon: '🎲',
    lore: 'search',
    input: { label: 'What did the party do?', placeholder: 'They burned the warehouse', required: true },
    choices: [],
  },
  { id: 'loose-threads', label: 'Loose threads', icon: '🧵', lore: 'recaps', input: null, choices: [] },
  {
    id: 'generate',
    label: 'Generate',
    icon: '✨',
    lore: 'search',
    input: { label: 'Hint', placeholder: '', required: false },
    choices: ['NPC', 'Loot'],
  },
  { id: 'recap-to-prep', label: 'Recap to prep', icon: '📜', lore: 'recap', input: null, choices: [] },
]

/** A saved Live card, as GET live-cards returns it. */
export function liveCard(id: number, extra: Partial<LiveCard> = {}): LiveCard {
  return {
    id,
    button: 'npc',
    input: '',
    reply: '1. Mara\n2. Tobin\n3. Wex',
    state: 'done',
    sources: { type: 'sources', entries: [], search_note: null },
    created_at: '2026-12-05T12:00:00Z',
    ...extra,
  }
}

const GB = 1_000_000_000

/** What GET /api/model-settings answers: Live on fake-small, Prep on fake-model. */
/** A day of Live play with its cards (oldest first). */
/** A rename's title as the server takes it: one line, 1 to 80 characters; else null. */
function renamedTitle(body: Record<string, unknown>): string | null {
  const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : ''
  return title && title.length <= 80 ? title : null
}

/** A day of Live cards for a test. */
export function liveDay(id: number, title: string | null, startedAt: string, cards: LiveCard[]): LiveDay {
  return {
    id,
    title,
    started_at: startedAt,
    updated_at: cards.at(-1)?.created_at ?? startedAt,
    card_count: cards.length,
    cards,
  }
}

/** A saved chat: the DM's message and a finished reply, unless messages are given. */
export function savedChat(id: number, title: string, updatedAt: string, extra: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title,
    created_at: updatedAt,
    updated_at: updatedAt,
    messages: [
      { id: 1, role: 'user', content: title, state: null, sources: null, created_at: updatedAt },
      {
        id: 2,
        role: 'assistant',
        content: `A reply about ${title}.`,
        state: 'done',
        sources: { type: 'sources', entries: [], search_note: null },
        created_at: updatedAt,
      },
    ],
    ...extra,
  }
}

/** Model settings for a test, with both modes' models installed. */
export function modelSettings(extra: Partial<ModelSettings> = {}): ModelSettings {
  return {
    prep: {
      model: 'fake-model',
      keep_alive: '5m',
      default_model: 'fake-model',
      default_keep_alive: '5m',
      num_ctx: 8192,
      installed: true,
      provider: 'ollama',
      alias: 'smart',
      default_alias: 'smart',
    },
    live: {
      model: 'fake-small',
      keep_alive: '30m',
      default_model: 'fake-small',
      default_keep_alive: '30m',
      num_ctx: 4096,
      installed: true,
      provider: 'ollama',
      alias: 'fast',
      default_alias: 'fast',
    },
    keep_alives: ['5m', '15m', '30m', '1h', '2h'],
    ollama: 'ok',
    models: [
      { name: 'fake-model:latest', size: 8 * GB, parameter_size: '12B', recommended: ['prep'] },
      { name: 'fake-small:latest', size: 3 * GB, parameter_size: '4B', recommended: ['live'] },
    ],
    memory: { needed: 12 * 2 ** 30, limit: 18 * 2 ** 30, total: 24 * 2 ** 30, fits: true },
    hailiq: { ready: false, confirmed: false, paid_replies: 'free', privacy: 'open' },
    ...extra,
  }
}

/**
 * A fake LoreIQ API in place of fetch, for unit tests. It keeps campaigns, lore, chats, Live cards,
 * vaults and settings in memory, records each call, and can be set to fail, hang or be down.
 */
export function fakeApi(initial: Campaign[] = [], lore: LoreEntry[] = []) {
  const state = {
    campaigns: initial.map((item) => ({ ...item })),
    lore: lore.map((item) => ({ ...item })),
    calls: [] as Call[],
    /** When true, every request fails as if the server were down. */
    down: false,
    /** Requests to a path hang until released; for loading states. */
    hold: null as Promise<void> | null,
    /** When set, only the requests this picks out are held. */
    holdOnly: null as ((method: string, path: string) => boolean) | null,
    /** Requests this picks out fail with a 500. */
    fail: null as ((method: string, path: string) => boolean) | null,
    /** Each campaign's vault; a campaign missing here has none. Tests may edit
     *  these to move an import along. */
    vaults: new Map<number, VaultStatus>(),
    /** Each campaign's Live feed, oldest first. */
    cards: new Map<number, LiveCard[]>(),
    /** Each campaign's days of Live play, as GET live-days/:id returns them. A tap
     *  adds its card to the newest day (one is started if there's none). */
    liveDays: new Map<number, LiveDay[]>(),
    /** Each campaign's saved chats, oldest first; the chat saves into these. */
    conversations: new Map<number, Conversation[]>(),
    /** Each mode's model; PUTs change it the way the server does. */
    models: modelSettings(),
    /** What GET /api/hailiq answers. */
    hailiq: { state: 'ok', message: null, aliases: ['fast', 'smart'] } as HailIQState,
    /** What warming the Live model answers; null for success (204). */
    warmError: null as { status: number; code: string; message: string } | null,
    /** What a quick-button tap fails with before it streams; null to answer. */
    quickError: null as { status: number; code: string; message: string } | null,
    /** What sending in the chat fails with before it streams; null to answer. */
    chatError: null as { status: number; code: string; message: string } | null,
    /** What a quick-button tap streams back, after its sources. */
    quickReply: (button: string, input: string) =>
      `1. A ${button}${input ? ` ${input}` : ''}\n2. Another\n3. A third`,
    /** Who's asking, the way the server decides it: this Mac by default. A paired
     *  device is refused admin; an unpaired one, everything but /api/access. */
    device: 'mac' as Device,
    /** Ollama as GET /api/ollama reports it; /api/status follows its state. Running
     *  outside LoreIQ by default; Start makes it LoreIQ's own, Stop ends that. */
    ollama: {
      state: 'running',
      managed: false,
      can_start: true,
      control: 'available',
      url: 'http://localhost:11434',
    } as OllamaState,
    /** What Start fails with; null to start. */
    ollamaStartError: null as { status: number; code: string; message: string } | null,
    /** What GET /api/lan answers: LAN access off unless a test turns it on. */
    lan: {
      enabled: false,
      port: 8000,
      address_url: null,
      name_url: null,
      address_qr_svg: null,
      name_qr_svg: null,
    } as LanInfo,
  }
  let nextCardId = 1000
  let nextConversationId = 500
  let nextDayId = 700
  /** The campaign's saved chats, starting an empty list the first time. */
  const conversationsOf = (campaignId: number) => {
    if (!state.conversations.has(campaignId)) state.conversations.set(campaignId, [])
    return state.conversations.get(campaignId)!
  }
  /** Newest activity first, like the server. */
  const byActivity = (campaignId: number) =>
    [...conversationsOf(campaignId)].sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id)
  /** The campaign's Live cards, starting an empty list the first time. */
  const cardsOf = (campaignId: number) => {
    if (!state.cards.has(campaignId)) state.cards.set(campaignId, [])
    return state.cards.get(campaignId)!
  }
  /** A streamed (JSON lines) response of the given lines. */
  const stream = (lines: unknown[]) =>
    new Response(lines.map((item) => JSON.stringify(item)).join('\n') + '\n', {
      headers: { 'Content-Type': 'application/jsonl' },
    })

  /** Answer a Live request (the feed, or a tap), or null when it isn't one. */
  const handleLive = (method: string, path: string, body: Record<string, unknown>): Response | null => {
    const url = new URL(path, 'http://test')
    const match = url.pathname.match(/^\/api\/campaigns\/(\d+)\/(?:live-cards|quick\/([^/]+))$/)
    if (!match) return null
    const campaignId = Number(match[1])
    if (!state.campaigns.some((item) => item.id === campaignId)) {
      return error(404, 'campaign_not_found', "That campaign doesn't exist.")
    }
    const cards = cardsOf(campaignId)
    if (match[2]) {
      const button = decodeURIComponent(match[2])
      if (!quickButtons.some((item) => item.id === button)) {
        return error(404, 'quick_button_not_found', `There's no quick button "${button}".`)
      }
      if (state.quickError) {
        const { status, code, message } = state.quickError
        return error(status, code, message)
      }
      const input = String(body.input ?? '')
      const reply = state.quickReply(button, input)
      const sources = { type: 'sources', entries: [], search_note: null }
      const card = liveCard(nextCardId++, { button, input, reply, sources: sources as LiveCard['sources'] })
      cards.push(card)
      const days = daysOf(campaignId)
      let today = days.at(-1)
      if (!today) {
        today = liveDay(nextDayId++, null, card.created_at, [])
        days.push(today)
      }
      today.cards.push(card)
      today.card_count = today.cards.length
      today.updated_at = card.created_at
      return stream([sources, { type: 'token', text: reply }, { type: 'done' }])
    }
    if (method === 'DELETE') {
      state.cards.set(campaignId, []) // the Live screen only: the days keep them
      return new Response(null, { status: 204 })
    }
    const before = Number(url.searchParams.get('before') ?? Infinity)
    const older = [...cards].reverse().filter((card) => card.id < before)
    return Response.json({ cards: older.slice(0, 50), more: older.length > 50 })
  }
  /** The campaign's Live days, starting an empty list the first time. */
  const daysOf = (campaignId: number) => {
    if (!state.liveDays.has(campaignId)) state.liveDays.set(campaignId, [])
    return state.liveDays.get(campaignId)!
  }
  /** Answer a Live day request (list, rename, delete), or null when it isn't one. */
  const handleLiveDays = (method: string, path: string, body: Record<string, unknown>): Response | null => {
    const match = path.match(/^\/api\/campaigns\/(\d+)\/live-days(?:\/(\d+))?$/)
    if (!match || !['GET', 'PATCH', 'DELETE'].includes(method)) return null
    if (method !== 'GET' && !match[2]) return null
    const campaignId = Number(match[1])
    if (!state.campaigns.some((item) => item.id === campaignId)) {
      return error(404, 'campaign_not_found', "That campaign doesn't exist.")
    }
    const days = daysOf(campaignId)
    if (match[2]) {
      const one = days.find((item) => item.id === Number(match[2]))
      if (!one) return error(404, 'live_day_not_found', 'No such day.')
      if (method === 'PATCH') {
        const title = renamedTitle(body)
        if (title === null) return error(422, 'validation_error', 'A title is 1 to 80 characters.')
        one.title = title
        const { cards: _cards, ...summary } = one
        return Response.json(summary)
      }
      if (method === 'DELETE') {
        days.splice(days.indexOf(one), 1)
        const gone = new Set(one.cards.map((card) => card.id))
        state.cards.set(campaignId, cardsOf(campaignId).filter((card) => !gone.has(card.id)))
        return new Response(null, { status: 204 })
      }
      return Response.json(one)
    }
    const sorted = [...days].sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id)
    return Response.json({ days: sorted.map(({ cards: _cards, ...summary }) => summary) })
  }
  /** The campaign's vault status, starting with no vault the first time. */
  const vaultOf = (campaignId: number) => {
    if (!state.vaults.has(campaignId)) state.vaults.set(campaignId, noVault())
    return state.vaults.get(campaignId)!
  }
  /** Remove the campaign's vault entries from the lore. */
  const dropVaultEntries = (campaignId: number) => {
    state.lore = state.lore.filter((item) => !(item.campaign_id === campaignId && item.source === 'vault'))
  }

  /** Answer a vault request (status, set, import, clear), or null when it isn't one. */
  const handleVault = (method: string, path: string, body: Record<string, unknown>): Response | null => {
    const match = path.match(/^\/api\/campaigns\/(\d+)\/vault(\/import)?$/)
    if (!match) return null
    const campaignId = Number(match[1])
    if (!state.campaigns.some((item) => item.id === campaignId)) {
      return error(404, 'campaign_not_found', "That campaign doesn't exist.")
    }
    const vault = vaultOf(campaignId)
    if (match[2]) {
      if (vault.path === null) return error(409, 'vault_not_set', 'This campaign has no vault folder set.')
      if (vault.progress?.state !== 'running') vault.progress = progress()
      return Response.json(vault, { status: 202 })
    }
    if (method === 'PUT') {
      const folder = String(body.path).trim().replace(/\/+$/, '')
      if (folder === MISSING_FOLDER) {
        return error(400, 'vault_folder_not_found', `There's no folder at ${folder}.`)
      }
      // An imported campaign's vault notes (no folder yet) are kept for matching (D158).
      if (vault.path !== null && vault.path !== folder) {
        dropVaultEntries(campaignId)
        Object.assign(vault, { entry_count: 0, last_import: null })
      }
      Object.assign(vault, { path: folder, excludes: body.excludes ?? [], progress: progress({ phase: 'scanning' }) })
      return Response.json(vault)
    }
    if (method === 'DELETE') {
      dropVaultEntries(campaignId)
      state.vaults.set(campaignId, noVault())
      return Response.json(state.vaults.get(campaignId))
    }
    return Response.json(vault)
  }
  let pairings = 0
  const MAC_ONLY = [
    (method: string, path: string) => method === 'PUT' && path.startsWith('/api/model-settings/'),
    (_method: string, path: string) => path === '/api/hailiq-settings',
    (method: string, path: string) => method === 'DELETE' && /^\/api\/campaigns\/\d+$/.test(path),
    // Downloading and importing a whole campaign (D159).
    (_method: string, path: string) => /^\/api\/campaigns\/(?:\d+\/export|import)$/.test(path),
    (_method: string, path: string) => path.startsWith('/api/lan'),
    (method: string, path: string) => method === 'POST' && path === '/api/ollama/stop',
    // Renaming and deleting saved chats and Live days (D121).
    (method: string, path: string) =>
      ['PATCH', 'DELETE'].includes(method) &&
      /^\/api\/campaigns\/\d+\/(?:conversations|live-days)\/\d+$/.test(path),
  ]
  /**
   * Answer the pairing, LAN and Ollama requests, and refuse what this device may not do; null for
   * anything else.
   */
  const handleAccess = (method: string, path: string): Response | null => {
    if (path === '/api/access') return Response.json({ device: state.device, lan: state.lan.enabled })
    if (state.device === 'unpaired') {
      return error(401, 'not_paired', "This device isn't paired.")
    }
    if (state.device === 'paired' && MAC_ONLY.some((check) => check(method, path))) {
      return error(403, 'mac_only', 'Only the Mac running LoreIQ can do this.')
    }
    if (path === '/api/lan' && method === 'GET') return Response.json(state.lan)
    if (path === '/api/ollama' && method === 'GET') return Response.json(state.ollama)
    if (path === '/api/ollama/start' && method === 'POST') {
      if (state.ollamaStartError) {
        const { status, code, message } = state.ollamaStartError
        return error(status, code, message)
      }
      if (state.ollama.state === 'stopped') state.ollama = { ...state.ollama, state: 'running', managed: true }
      return Response.json(state.ollama)
    }
    if (path === '/api/ollama/stop' && method === 'POST') {
      if (!state.ollama.managed || state.ollama.state !== 'running') {
        return error(409, 'ollama_not_managed', 'Ollama is running outside LoreIQ, so stop it there.')
      }
      state.ollama = { ...state.ollama, state: 'stopped', managed: false }
      return Response.json(state.ollama)
    }
    if (path === '/api/lan/unpair' && method === 'POST') {
      pairings += 1
      state.lan = {
        ...state.lan,
        address_qr_svg: state.lan.address_url && `<svg><!-- ip pairing ${pairings} --></svg>`,
        name_qr_svg: state.lan.name_url && `<svg><!-- name pairing ${pairings} --></svg>`,
      }
      return Response.json(state.lan)
    }
    return null
  }

  /** Answer a model settings request (read, change, warm), or null when it isn't one. */
  const handleModelSettings = (
    method: string,
    path: string,
    body: Record<string, unknown>,
  ): Response | null => {
    if (path === '/api/model-settings' && method === 'GET') return Response.json(state.models)
    if (path === '/api/hailiq') return Response.json(state.hailiq)
    if (path === '/api/hailiq-settings') {
      state.models = { ...state.models, hailiq: { ...state.models.hailiq, ...body } }
      return Response.json(state.models)
    }
    const match = path.match(/^\/api\/model-settings\/(live|prep)(\/warm)?$/)
    if (!match) return null
    const mode = match[1] as 'live' | 'prep'
    if (match[2]) {
      const failure = state.warmError
      return failure
        ? error(failure.status, failure.code, failure.message)
        : new Response(null, { status: 204 })
    }
    const current = { ...state.models[mode] }
    if ('model' in body) {
      const model = body.model as string | null
      if (model !== null && !state.models.models.some((item) => item.name === model)) {
        return error(422, 'model_not_installed', `The model "${model}" isn't installed.`)
      }
      current.model = model ?? current.default_model
      current.installed = true
    }
    if ('keep_alive' in body) {
      const keepAlive = body.keep_alive as typeof current.keep_alive | null
      current.keep_alive = keepAlive ?? current.default_keep_alive
    }
    if (body.provider === 'hailiq' && !state.models.hailiq.confirmed) {
      if (!body.confirm_hailiq) return error(422, 'hailiq_not_confirmed', 'Confirm first.')
      state.models = { ...state.models, hailiq: { ...state.models.hailiq, confirmed: true } }
    }
    if ('provider' in body) {
      current.provider = (body.provider as typeof current.provider | null) ?? 'ollama'
    }
    if ('alias' in body) current.alias = (body.alias as string | null) ?? current.default_alias
    state.models = { ...state.models, [mode]: current }
    return Response.json(state.models)
  }

  let nextId = Math.max(0, ...initial.map((item) => item.id)) + 1
  let nextEntryId = Math.max(0, ...lore.map((item) => item.id)) + 1
  /** Text as compared, ignoring case. */
  const fold = (text: string) => text.toLowerCase()

  /** Answer a lore request (the pack, types, tags, entries), or null when it isn't one. */
  const handleLore = (method: string, path: string, body: Partial<LoreEntry>): Response | null => {
    if (path === '/api/pack') {
      return Response.json({
        id: 'codm',
        name: 'CoDM',
        version: '1.0.0',
        description: '',
        lore_types: loreTypes,
        quick_buttons: quickButtons,
        prep_actions: prepActions,
      })
    }
    const recapsPath = path.match(/^\/api\/campaigns\/(\d+)\/recaps$/)
    if (recapsPath && method === 'GET') {
      const campaignId = Number(recapsPath[1])
      if (!state.campaigns.some((item) => item.id === campaignId)) {
        return error(404, 'campaign_not_found', "That campaign doesn't exist.")
      }
      // Oldest first, by name with numbers as numbers, as the server sorts them.
      const recaps = state.lore
        .filter((item) => item.campaign_id === campaignId && item.type === 'recap')
        .map(({ id, name }) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
      return Response.json({ recaps })
    }
    const url = new URL(path, 'http://test')
    const match = url.pathname.match(/^\/api\/campaigns\/(\d+)\/(lore|tags)(?:\/(\d+))?$/)
    if (!match) return null
    const campaignId = Number(match[1])
    if (!state.campaigns.some((item) => item.id === campaignId)) {
      return error(404, 'campaign_not_found', "That campaign doesn't exist.")
    }
    const own = state.lore.filter((item) => item.campaign_id === campaignId)
    if (match[2] === 'tags') {
      const counts = new Map<string, number>()
      for (const item of own) for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
      return Response.json(
        [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => ({ name, count })),
      )
    }
    if (!match[3]) {
      if (method === 'POST') {
        const created = entry(nextEntryId++, campaignId, body.name ?? '', body)
        state.lore.push(created)
        return Response.json(created, { status: 201 })
      }
      const type = url.searchParams.get('type')
      const tag = url.searchParams.get('tag')
      const q = fold(url.searchParams.get('q') ?? '')
      /**
       * Whether the search is in an entry's name or aliases. Like the API, the list puts those
       * first, by name, then entries whose text holds the search as a phrase (the real one ranks
       * every word by BM25).
       */
      const named = (item: LoreEntry) => [item.name, ...item.aliases].some((name) => fold(name).includes(q))
      const found = own
        .filter((item) => !type || item.type === type)
        .filter((item) => !tag || item.tags.some((name) => fold(name) === fold(tag)))
        .filter((item) => !q || named(item) || fold(item.body).includes(q))
        .sort((a, b) => Number(!!q && !named(a)) - Number(!!q && !named(b)) || a.name.localeCompare(b.name))
        .map(({ body: text, fields: _fields, link_aliases: _called, links: _links, backlinks: _back, ...rest }) => {
          const at = q && !named(rest as LoreEntry) ? fold(text).indexOf(q) : -1
          return {
            ...rest,
            excerpt: text.split('\n').find((line) => line.trim())?.trim() ?? '',
            text_match:
              at < 0
                ? null
                : [
                    { text: text.slice(0, at), hit: false },
                    { text: text.slice(at, at + q.length), hit: true },
                    { text: text.slice(at + q.length), hit: false },
                  ].filter((part) => part.text),
          }
        })
      return Response.json(found)
    }
    const item = own.find((candidate) => candidate.id === Number(match[3]))
    if (!item) return error(404, 'lore_entry_not_found', "That lore entry doesn't exist.")
    if (method === 'GET') return Response.json(item)
    if (method === 'PATCH') {
      Object.assign(item, body, { updated_at: '2026-12-04T11:00:00.000Z' })
      return Response.json(item)
    }
    state.lore = state.lore.filter((candidate) => candidate !== item)
    return new Response(null, { status: 204 })
  }

  /** Whether another campaign already has this name (ignoring case). */
  const taken = (name: string, except?: number) =>
    state.campaigns.some(
      (item) => item.id !== except && item.name.toLowerCase() === name.toLowerCase(),
    )

  /** Answer any request: the handlers above in turn, then campaigns, chats and the rest. */
  const handle = (method: string, path: string, body: Record<string, string>): Response => {
    const loreResponse = handleLore(method, path, body as Partial<LoreEntry>)
    if (loreResponse) return loreResponse
    const vaultResponse = handleVault(method, path, body)
    if (vaultResponse) return vaultResponse
    const liveResponse = handleLive(method, path, (body ?? {}) as Record<string, unknown>)
    if (liveResponse) return liveResponse
    const daysResponse = handleLiveDays(method, path, body)
    if (daysResponse) return daysResponse
    const accessResponse = handleAccess(method, path)
    if (accessResponse) return accessResponse
    const settingsResponse = handleModelSettings(method, path, (body ?? {}) as Record<string, unknown>)
    if (settingsResponse) return settingsResponse
    if (path === '/api/status') {
      return Response.json({
        ollama: {
          reachable: state.ollama.state === 'running',
          url: 'u',
          prep_model: 'fake-model',
          prep_model_installed: true,
          live_model: 'fake-model',
          live_model_installed: true,
          embed_model: 'fake-embed',
          embed_model_installed: true,
        },
      })
    }
    if (path === '/api/campaigns' && method === 'GET') return Response.json(state.campaigns)
    if (path === '/api/campaigns' && method === 'POST') {
      if (taken(body.name)) {
        return error(409, 'campaign_name_taken', `A campaign called "${body.name}" already exists.`)
      }
      const created = campaign(nextId++, body.name, { description: body.description ?? '' })
      state.campaigns.unshift(created)
      return Response.json(created, { status: 201 })
    }
    if (path === '/api/campaigns/import' && method === 'POST') {
      const file = body as unknown as { format?: string; campaign?: { name: string; description?: string } }
      if (typeof file !== 'object' || file.format !== 'loreiq-campaign' || !file.campaign) {
        return error(422, 'invalid_export', "That file isn't a LoreIQ campaign export.")
      }
      let name = file.campaign.name
      for (let number = 1; taken(name); number++) {
        name = `${file.campaign.name} (imported${number === 1 ? '' : ` ${number}`})`
      }
      const created = campaign(nextId++, name, { description: file.campaign.description ?? '' })
      state.campaigns.unshift(created)
      return Response.json(created, { status: 201 })
    }
    const chat = path.match(/^\/api\/campaigns\/(\d+)\/chat$/)
    if (chat && method === 'POST') {
      const found = state.campaigns.find((item) => item.id === Number(chat[1]))
      if (!found) return error(404, 'campaign_not_found', "That campaign doesn't exist.")
      if (state.chatError) {
        const { status, code, message } = state.chatError
        return error(status, code, message)
      }
      const request = body as unknown as {
        message?: string
        conversation_id: number | null
        earlier?: { role: 'user' | 'assistant'; content: string }[]
        quick?: { button: string; input: string }
        prep?: { action: string; input?: string; choice?: string; recap_id?: number }
      }
      // A quick button starts a chat with its Prep request, shown by its label.
      let label: string | null = null
      let latest = request.message ?? ''
      if (request.quick) {
        const { button: id, input } = request.quick
        const button = quickButtons.find((item) => item.id === id)
        if (!button) return error(404, 'quick_button_not_found', `There's no quick button "${id}".`)
        const title = `${button.icon} ${button.label}`.trim()
        label = input ? `${title} — ${input}` : title
        latest = `Prep request for ${button.label}: ${input || 'nothing'}`
      }
      // A Prep action does too: here its request names the action and its answers.
      if (request.prep) {
        const { action: id, input = '', choice, recap_id } = request.prep
        const action = prepActions.find((item) => item.id === id)
        if (!action) return error(404, 'prep_action_not_found', `There's no Prep action "${id}".`)
        const recaps = state.lore.filter((item) => item.campaign_id === found.id && item.type === 'recap')
        if (action.lore !== 'search' && recaps.length === 0) {
          return error(404, 'recap_not_found', 'This campaign has no session recaps yet.')
        }
        const recap = action.lore === 'recap' ? recaps.find((item) => item.id === recap_id) ?? recaps.at(-1) : undefined
        const shown = recap?.name ?? (choice ? (input ? `${choice}: ${input}` : choice) : input)
        const title = `${action.icon} ${action.label}`
        label = shown ? `${title} — ${shown}` : title
        latest = `Action ${action.label}: ${[choice, input, recap?.name].filter(Boolean).join(', ') || 'nothing'}`
      }
      const text = `${found.name} heard: ${latest}`
      const saved = conversationsOf(found.id)
      let conversation = saved.find((item) => item.id === request.conversation_id)
      if (request.conversation_id != null && !conversation) {
        return error(404, 'conversation_not_found', `There's no conversation ${request.conversation_id} here.`)
      }
      const at = new Date(Date.now() + saved.length).toISOString()
      if (!conversation) {
        conversation = { id: nextConversationId++, title: label ?? latest, created_at: at, updated_at: at, messages: [] }
        saved.push(conversation)
      }
      // Like the retriever, roughly: the campaign's entries the message names.
      const entries = state.lore
        .filter((item) => item.campaign_id === found.id)
        .filter((item) => latest.toLowerCase().includes(item.name.toLowerCase()))
        .map((item) => ({
          id: item.id,
          name: item.name,
          type: item.type,
          dm_only: item.dm_only,
          score: 0.03,
          reasons: [{ kind: 'named' as const, via: null }],
        }))
      const sources = { type: 'sources' as const, entries, search_note: null }
      for (const turn of request.earlier ?? []) {
        const reply = turn.role === 'assistant'
        conversation.messages.push({
          id: conversation.messages.length + 1,
          role: turn.role,
          content: turn.content,
          state: reply ? 'done' : null,
          sources: reply ? { type: 'sources', entries: [], search_note: null } : null,
          created_at: at,
        })
      }
      const count = conversation.messages.length
      conversation.messages.push(
        { id: count + 1, role: 'user', content: latest, label, state: null, sources: null, created_at: at },
        { id: count + 2, role: 'assistant', content: text, state: 'done', sources, created_at: at },
      )
      conversation.updated_at = at
      const lines = [{ type: 'conversation', id: conversation.id }, sources, { type: 'token', text }, { type: 'done' }]
      return new Response(lines.map((item) => JSON.stringify(item)).join('\n') + '\n', {
        headers: { 'Content-Type': 'application/jsonl' },
      })
    }
    const conversations = path.match(/^\/api\/campaigns\/(\d+)\/conversations(?:\/(latest|\d+))?$/)
    if (conversations && conversations[2] && conversations[2] !== 'latest' && ['PATCH', 'DELETE'].includes(method)) {
      const campaignId = Number(conversations[1])
      if (!state.campaigns.some((item) => item.id === campaignId)) {
        return error(404, 'campaign_not_found', "That campaign doesn't exist.")
      }
      const saved = conversationsOf(campaignId)
      const one = saved.find((item) => item.id === Number(conversations[2]))
      if (!one) return error(404, 'conversation_not_found', 'No such conversation.')
      if (method === 'DELETE') {
        saved.splice(saved.indexOf(one), 1)
        return new Response(null, { status: 204 })
      }
      const title = renamedTitle(body)
      if (title === null) return error(422, 'validation_error', 'A title is 1 to 80 characters.')
      one.title = title
      const { id, created_at, updated_at } = one
      return Response.json({ id, title, created_at, updated_at })
    }
    if (conversations && method === 'GET') {
      const campaignId = Number(conversations[1])
      if (!state.campaigns.some((item) => item.id === campaignId)) {
        return error(404, 'campaign_not_found', "That campaign doesn't exist.")
      }
      const sorted = byActivity(campaignId)
      if (conversations[2] === 'latest') return Response.json(sorted[0] ?? null)
      if (conversations[2]) {
        const one = sorted.find((item) => item.id === Number(conversations[2]))
        return one ? Response.json(one) : error(404, 'conversation_not_found', 'No such conversation.')
      }
      const summaries = sorted.map(({ id, title, created_at, updated_at, client }) => ({
        id,
        title,
        created_at,
        updated_at,
        client: client ?? 'web',
      }))
      return Response.json({ conversations: summaries })
    }
    const match = path.match(/^\/api\/campaigns\/(\d+)(\/open)?$/)
    const found = match && state.campaigns.find((item) => item.id === Number(match[1]))
    if (!found) return error(404, 'campaign_not_found', "That campaign doesn't exist.")
    if (match[2] && method === 'POST') return new Response(null, { status: 204 })
    if (method === 'GET') return Response.json(found)
    if (method === 'PATCH') {
      if (body.name && taken(body.name, found.id)) {
        return error(409, 'campaign_name_taken', `A campaign called "${body.name}" already exists.`)
      }
      Object.assign(found, body)
      return Response.json(found)
    }
    if (method === 'DELETE') {
      state.campaigns = state.campaigns.filter((item) => item !== found)
      state.conversations.delete(found.id) // the server's cascade
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 405 })
  }

  /**
   * A request body as JSON, or as text when it isn't JSON: an imported campaign file need not be,
   * and the route says so.
   */
  const parseBody = (text: string) => {
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      const body = init.body ? parseBody(init.body as string) : undefined
      state.calls.push({ method, path: input, body })
      if (state.hold && (!state.holdOnly || state.holdOnly(method, input))) await state.hold
      if (state.fail?.(method, input)) {
        return Response.json({ detail: { code: 'x', message: 'Boom.' } }, { status: 500 })
      }
      if (state.down) throw new TypeError('Failed to fetch')
      return handle(method, input, body ?? {})
    }),
  )

  return state
}
