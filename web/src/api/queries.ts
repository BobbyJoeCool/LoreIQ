// Shared, cached API data (TanStack Query). Every screen that shows campaigns reads
// the same cache, and a change (create, rename, delete) refreshes it everywhere.
import { useEffect, useRef } from 'react'
import {
  keepPreviousData,
  MutationCache,
  QueryCache,
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import {
  changeHailIQ,
  changeModelSettings,
  clearLiveCards,
  clearVault,
  createCampaign,
  createLore,
  deleteCampaign,
  deleteConversation,
  deleteLiveDay,
  deleteLore,
  getAccess,
  getCampaign,
  getConversation,
  getLiveDay,
  getHailIQ,
  getLan,
  getLore,
  getModelSettings,
  getOllama,
  getPack,
  getVault,
  importCampaign,
  hasCode,
  listCampaigns,
  listConversations,
  listLiveDays,
  listLiveCards,
  listLore,
  listRecaps,
  listTags,
  openCampaign,
  renameConversation,
  renameLiveDay,
  rescanVault,
  setVault,
  startOllama,
  stopOllama,
  unpairAll,
  updateCampaign,
  updateLore,
  type AccessInfo,
  type Device,
  type CampaignUpdate,
  type LoreEntryCreate,
  type LoreEntryUpdate,
  type LoreFilters,
  type Mode,
  type ModeChange,
  type VaultSettings,
  type VaultStatus,
} from './client'

/**
 * The app's query cache: no retries (a local server answers or it's down), and a call refused as
 * not paired shows the pairing screen.
 */
export function createQueryClient() {
  /**
   * Any call refused as "not paired" (the Mac pressed Unpair all devices, say) means this device
   * must pair again: the app shows the pairing screen.
   */
  const onError = (error: unknown) => {
    if (hasCode(error, 'not_paired')) {
      client.setQueryData<AccessInfo>(accessKey, { device: 'unpaired', lan: true })
    }
  }
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      // A local server either answers or it's down: retrying only delays the
      // banner. The banner's Retry button tries again.
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  return client
}

export const accessKey = ['access'] as const

/** Who this device is (the Mac, paired or unpaired) and whether LAN access is on. */
export function useAccess() {
  return useQuery({ queryKey: accessKey, queryFn: getAccess })
}

/** Who's asking, once the server has said: undefined until then. */
export function useDevice(): Device | undefined {
  return useAccess().data?.device
}

/** Whether this is the Mac running LoreIQ, which alone may use admin (D72).
 *  False until the server says, so a phone never briefly sees admin controls. */
export function useIsMac(): boolean {
  return useDevice() === 'mac'
}

export const lanKey = ['lan'] as const

/** The Phone access details (LAN URLs and pairing QR codes), fetched only when enabled. */
export function useLan(enabled: boolean) {
  return useQuery({ queryKey: lanKey, queryFn: getLan, enabled })
}

export const ollamaKey = ['ollama'] as const

/** Ollama's state for the Start and Stop buttons (D152–D154). */
export function useOllama() {
  return useQuery({ queryKey: ollamaKey, queryFn: getOllama })
}

/** Start or stop Ollama. Either way the installed models may have changed, so
 *  the Settings screen's list is asked for again. */
function useOllamaAction(action: typeof startOllama) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: action,
    onSuccess: (state) => {
      queryClient.setQueryData(ollamaKey, state)
      return queryClient.invalidateQueries({ queryKey: ['model-settings'] })
    },
    onError: () => queryClient.invalidateQueries({ queryKey: ollamaKey }),
  })
}

/** Start Ollama from LoreIQ. */
export const useStartOllama = () => useOllamaAction(startOllama)
/** Stop the Ollama LoreIQ started. */
export const useStopOllama = () => useOllamaAction(stopOllama)

/** Unpair every device; the answer has the new pairing QR codes. */
export function useUnpairAll() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: unpairAll,
    onSuccess: (info) => queryClient.setQueryData(lanKey, info),
  })
}

export const campaignKeys = {
  all: ['campaigns'] as const,
  one: (id: number) => ['campaigns', id] as const,
}

/** `fresh`: always refetch on mount, for screens that act on the order (the start page). */
export function useCampaigns({ fresh = false, enabled = true } = {}) {
  return useQuery({
    queryKey: campaignKeys.all,
    queryFn: listCampaigns,
    enabled,
    ...(fresh && { refetchOnMount: 'always' as const }),
  })
}

/** One campaign, with its lore count. */
export function useCampaign(id: number) {
  return useQuery({ queryKey: campaignKeys.one(id), queryFn: () => getCampaign(id) })
}

/** After any change, refetch every campaign query (the list and single ones). */
function useInvalidateCampaigns() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: campaignKeys.all })
}

/** Create a campaign, then reload the campaign lists. */
export function useCreateCampaign() {
  const invalidate = useInvalidateCampaigns()
  return useMutation({ mutationFn: createCampaign, onSuccess: invalidate })
}

/** Import a campaign from an export file, then reload the campaign lists. */
export function useImportCampaign() {
  const invalidate = useInvalidateCampaigns()
  return useMutation({ mutationFn: importCampaign, onSuccess: invalidate })
}

/** Rename a campaign or change its description, then reload the campaign lists. */
export function useUpdateCampaign() {
  const invalidate = useInvalidateCampaigns()
  return useMutation({
    mutationFn: ({ id, ...body }: CampaignUpdate & { id: number }) => updateCampaign(id, body),
    onSuccess: invalidate,
  })
}

/** Delete a campaign, drop its cached data and reload the lists. */
export function useDeleteCampaign() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: deleteCampaign,
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: campaignKeys.one(id) })
      return queryClient.invalidateQueries({ queryKey: campaignKeys.all })
    },
  })
}

/** Record that a campaign was opened, so LoreIQ starts there next time. */
export function useOpenCampaign() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: openCampaign,
    // Only the list's order changes; the campaign itself doesn't need refetching.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: campaignKeys.all, exact: true }),
  })
}

// --- Lore ---------------------------------------------------------------------
// Lore keys sit under their campaign's key, so dropping a deleted campaign's
// cache (removeQueries on campaignKeys.one) drops its lore too.

export const loreKeys = {
  all: (campaignId: number) => ['campaigns', campaignId, 'lore'] as const,
  list: (campaignId: number, filters: LoreFilters) =>
    ['campaigns', campaignId, 'lore', 'list', filters] as const,
  one: (campaignId: number, entryId: number) =>
    ['campaigns', campaignId, 'lore', 'entry', entryId] as const,
  tags: (campaignId: number) => ['campaigns', campaignId, 'lore', 'tags'] as const,
}

export const conversationKeys = {
  list: (campaignId: number) => ['campaigns', campaignId, 'conversations'] as const,
  one: (campaignId: number, conversationId: number) =>
    ['campaigns', campaignId, 'conversations', conversationId] as const,
}

/** The campaign's saved chats. Fetched each time History opens, since chats
 *  change as they're used, here or on another device. */
export function useConversations(campaignId: number) {
  return useQuery({
    queryKey: conversationKeys.list(campaignId),
    queryFn: () => listConversations(campaignId),
  })
}

/** A saved chat with all its messages. */
export function useConversation(campaignId: number, conversationId: number) {
  return useQuery({
    queryKey: conversationKeys.one(campaignId, conversationId),
    queryFn: () => getConversation(campaignId, conversationId),
  })
}

/** Rename a saved chat; the list and the chat show the new title. */
export function useRenameConversation(campaignId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, title }: { id: number; title: string }) =>
      renameConversation(campaignId, id, title),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: conversationKeys.list(campaignId) }),
  })
}

/** Delete a saved chat, drop it from the cache and reload the History list. */
export function useDeleteConversation(campaignId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => deleteConversation(campaignId, id),
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: conversationKeys.one(campaignId, id) })
      return queryClient.invalidateQueries({ queryKey: conversationKeys.list(campaignId), exact: true })
    },
  })
}

export const liveDayKeys = {
  list: (campaignId: number) => ['campaigns', campaignId, 'live-days'] as const,
  one: (campaignId: number, dayId: number) => ['campaigns', campaignId, 'live-days', dayId] as const,
}

/** The campaign's days of Live play, fetched each time History opens. */
export function useLiveDays(campaignId: number) {
  return useQuery({ queryKey: liveDayKeys.list(campaignId), queryFn: () => listLiveDays(campaignId) })
}

/** A day of Live play with its cards. */
export function useLiveDay(campaignId: number, dayId: number) {
  return useQuery({
    queryKey: liveDayKeys.one(campaignId, dayId),
    queryFn: () => getLiveDay(campaignId, dayId),
  })
}

/** The active edition pack: fixed while LoreIQ runs. */
export const packKey = ['pack'] as const

/** The pack's types, labels and suggested fields, in display order. */
export function useLoreTypes() {
  return useQuery({
    queryKey: packKey,
    queryFn: getPack,
    staleTime: Infinity,
    select: (pack) => pack.lore_types,
  })
}

/** Live mode's quick buttons, in the pack's order. */
/** The empty chat's Prep actions, from the pack. */
export function usePrepActions() {
  return useQuery({
    queryKey: packKey,
    queryFn: getPack,
    staleTime: Infinity,
    select: (pack) => pack.prep_actions,
  })
}

/** The campaign's session recaps, oldest first; fetched fresh each time it's shown. */
export function useRecaps(campaignId: number) {
  return useQuery({
    queryKey: [...campaignKeys.one(campaignId), 'recaps'] as const,
    queryFn: () => listRecaps(campaignId),
  })
}

/** The pack's quick buttons (the pack doesn't change while the app runs). */
export function useQuickButtons() {
  return useQuery({
    queryKey: packKey,
    queryFn: getPack,
    staleTime: Infinity,
    select: (pack) => pack.quick_buttons,
  })
}

export const liveKeys = {
  cards: (campaignId: number) => ['campaigns', campaignId, 'live-cards'] as const,
}

/** Rename a day of Live play, then reload the History list. */
export function useRenameLiveDay(campaignId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, title }: { id: number; title: string }) => renameLiveDay(campaignId, id, title),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: liveDayKeys.list(campaignId) }),
  })
}

/** Delete a Live day: its cards leave the Live screen too. */
export function useDeleteLiveDay(campaignId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => deleteLiveDay(campaignId, id),
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: liveDayKeys.one(campaignId, id) })
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: liveDayKeys.list(campaignId), exact: true }),
        queryClient.invalidateQueries({ queryKey: liveKeys.cards(campaignId) }),
      ])
    },
  })
}

/** The campaign's Live feed, newest first, a page at a time ("Show older"). */
export function useLiveCards(campaignId: number) {
  return useInfiniteQuery({
    queryKey: liveKeys.cards(campaignId),
    queryFn: ({ pageParam }) => listLiveCards(campaignId, pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.more ? last.cards.at(-1)?.id : undefined),
  })
}

/** Clear the Live feed, then reload it. */
export function useClearLiveCards(campaignId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => clearLiveCards(campaignId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: liveKeys.cards(campaignId) }),
  })
}

export const modelSettingsKey = ['model-settings'] as const

/** Each mode's model and keep-alive, and the installed models, for Settings. */
export function useModelSettings() {
  return useQuery({ queryKey: modelSettingsKey, queryFn: getModelSettings })
}

/**
 * Whether HailIQ answers, and its aliases.
 *
 * @param enabled - False while HailIQ isn't set up, when there's nothing to ask.
 * @returns The query.
 */
export function useHailIQ(enabled: boolean) {
  return useQuery({ queryKey: ['hailiq'], queryFn: getHailIQ, enabled })
}

/**
 * Saves the choices for every HailIQ reply. In line with the modes' own changes, for the reason
 * useChangeModelSettings gives.
 *
 * @returns The mutation.
 */
export function useChangeHailIQ() {
  const queryClient = useQueryClient()
  return useMutation({
    scope: { id: 'model-settings' },
    mutationFn: changeHailIQ,
    onSuccess: (settings) => queryClient.setQueryData(modelSettingsKey, settings),
  })
}

/** Saves one change; the answer is the whole new state, so the screen shows it as is.
 * Saves from every card run one at a time, so each answer already includes the
 * changes before it and the last one to arrive is the newest. `confirm` first saves
 * the DM's agreement to notes being sent to HailIQ, which the server insists on. */
export function useChangeModelSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    scope: { id: 'model-settings' },
    mutationFn: async ({
      mode,
      change,
      confirm = false,
    }: {
      mode: Mode
      change: ModeChange
      confirm?: boolean
    }) => {
      if (confirm) await changeHailIQ({ confirmed: true })
      return changeModelSettings(mode, change)
    },
    onSuccess: (settings) => queryClient.setQueryData(modelSettingsKey, settings),
  })
}

/** The campaign's lore entries for the filters, keeping the last results on screen while new ones load. */
export function useLoreList(campaignId: number, filters: LoreFilters) {
  return useQuery({
    queryKey: loreKeys.list(campaignId, filters),
    queryFn: () => listLore(campaignId, filters),
    // While a new search loads, keep showing the last results instead of a spinner.
    placeholderData: keepPreviousData,
  })
}

/** One lore entry, with its aliases, tags, links and backlinks. */
export function useLoreEntry(campaignId: number, entryId: number) {
  return useQuery({
    queryKey: loreKeys.one(campaignId, entryId),
    queryFn: () => getLore(campaignId, entryId),
  })
}

/** The campaign's tags, for suggestions. */
export function useTags(campaignId: number) {
  return useQuery({ queryKey: loreKeys.tags(campaignId), queryFn: () => listTags(campaignId) })
}

/** After a lore change: the campaign's lore (lists, entries, tags), and the
 *  campaign itself, whose lore count may have changed. */
function useInvalidateLore(campaignId: number) {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: loreKeys.all(campaignId) }),
      queryClient.invalidateQueries({ queryKey: campaignKeys.one(campaignId), exact: true }),
      queryClient.invalidateQueries({ queryKey: campaignKeys.all, exact: true }),
    ])
}

/** Create a lore entry, then reload the campaign's lore. */
export function useCreateLore(campaignId: number) {
  const invalidate = useInvalidateLore(campaignId)
  return useMutation({
    mutationFn: (body: LoreEntryCreate) => createLore(campaignId, body),
    onSuccess: invalidate,
  })
}

/** Change a lore entry, then reload the campaign's lore. */
export function useUpdateLore(campaignId: number, entryId: number) {
  const invalidate = useInvalidateLore(campaignId)
  return useMutation({
    mutationFn: (body: LoreEntryUpdate) => updateLore(campaignId, entryId, body),
    onSuccess: invalidate,
  })
}

/** Delete a lore entry, drop it from the cache and reload the campaign's lore. */
export function useDeleteLore(campaignId: number) {
  const queryClient = useQueryClient()
  const invalidate = useInvalidateLore(campaignId)
  return useMutation({
    mutationFn: (entryId: number) => deleteLore(campaignId, entryId),
    onSuccess: (_, entryId) => {
      queryClient.removeQueries({ queryKey: loreKeys.one(campaignId, entryId) })
      return invalidate()
    },
  })
}

// --- Vault --------------------------------------------------------------------
// The vault's status sits under its campaign too. While an import runs, the
// status is polled; when one finishes, the campaign's lore is refetched. A
// connected vault is also polled now and then: LoreIQ re-imports it on its own
// when notes are saved.

/** How often the vault status is polled while an import runs. */
export const VAULT_POLL_MS = 1000
/** How often a connected vault's status is polled otherwise. */
export const VAULT_IDLE_POLL_MS = 5000

export const vaultKeys = {
  one: (campaignId: number) => ['campaigns', campaignId, 'vault'] as const,
}

/** Whether a vault import is running. */
const isRunning = (status: VaultStatus | undefined) => status?.progress?.state === 'running'
/** Still worth polling: an import is running, or the notes are being embedded. */
const isBusy = (status: VaultStatus | undefined) =>
  isRunning(status) || status?.search.state === 'embedding'

/**
 * The campaign's vault status, polled often while an import or indexing runs and slowly while a
 * vault is connected. Reloads the lore when an import finishes.
 */
export function useVault(campaignId: number) {
  const invalidate = useInvalidateLore(campaignId)
  const query = useQuery({
    queryKey: vaultKeys.one(campaignId),
    queryFn: () => getVault(campaignId),
    refetchInterval: (current) => {
      const status = current.state.data
      if (isBusy(status)) return VAULT_POLL_MS
      return status?.path ? VAULT_IDLE_POLL_MS : false
    },
  })
  // An import that finished since the last look has changed the lore, even one
  // that started and ended between two polls.
  const lastSeen = useRef<string | undefined>(undefined)
  const progress = query.data?.progress
  const seen = query.data ? `${progress?.state ?? 'none'} ${progress?.finished_at ?? ''}` : undefined
  useEffect(() => {
    if (seen === undefined) return
    const finishedSince = lastSeen.current !== undefined && seen !== lastSeen.current
    if (finishedSince && !seen.startsWith('running')) void invalidate()
    lastSeen.current = seen
  }, [seen, invalidate])
  return query
}

/** A vault change returns the new status (its import just started) and may have
 *  removed entries, so the status is stored and the lore refetched. */
function useVaultMutation<T>(campaignId: number, call: (value: T) => Promise<VaultStatus>) {
  const queryClient = useQueryClient()
  const invalidate = useInvalidateLore(campaignId)
  return useMutation({
    mutationFn: call,
    onSuccess: (status) => {
      queryClient.setQueryData(vaultKeys.one(campaignId), status)
      return invalidate()
    },
  })
}

/** Set the vault folder and excludes, which starts an import. */
export const useSetVault = (campaignId: number) =>
  useVaultMutation(campaignId, (body: VaultSettings) => setVault(campaignId, body))
/** Disconnect the vault, removing its entries. */
export const useClearVault = (campaignId: number) =>
  useVaultMutation(campaignId, () => clearVault(campaignId))
/** Import the vault again now. */
export const useRescanVault = (campaignId: number) =>
  useVaultMutation(campaignId, () => rescanVault(campaignId))
