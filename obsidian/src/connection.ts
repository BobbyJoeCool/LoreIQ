// Is LoreIQ ready for this vault? Checks the server, Ollama, and which campaign uses the vault,
// and turns the answers into one state with a plain message. No Obsidian API here, so it's tested
// on its own; main.ts shows the state in the status bar.

import type { components } from './api/schema'
import { checkHealth, type GetJson } from './health'

type Campaign = components['schemas']['Campaign']
type Status = components['schemas']['Status']

/** A campaign as the plugin needs it. */
export interface CampaignRef {
  id: number
  name: string
}

export type Connection =
  | { kind: 'not-running'; message: string }
  | { kind: 'ollama-off'; message: string; campaign: CampaignRef | null }
  | { kind: 'no-vault-path'; message: string }
  | { kind: 'no-campaign'; message: string }
  | { kind: 'choose'; message: string; campaigns: CampaignRef[] }
  | {
      kind: 'ready'
      message: string
      campaign: CampaignRef
      /** Every campaign using this vault, so the DM can switch to another. */
      campaigns: CampaignRef[]
      warning: string | null
    }
  | { kind: 'error'; message: string }

const OLLAMA_OFF =
  "Can't reach Ollama. Open the Ollama app (or run `ollama serve`), then check again."

/** Prep, which every plugin request uses, is on HailIQ and can work without Ollama; this is what's missing.
 *  Whether HailIQ answers isn't checked here, so it isn't claimed. */
const HAILIQ_ONLY =
  "Replies are set to come from HailIQ, but Ollama isn't running. Nothing can step in if HailIQ fails, and lore is found by names and keywords only. To fix that, open the Ollama app (or run `ollama serve`)."

function isStatus(value: unknown): value is Status {
  if (typeof value !== 'object' || value === null) return false
  const ollama = (value as Record<string, unknown>).ollama
  return typeof ollama === 'object' && ollama !== null && 'reachable' in ollama
}

function isCampaignList(value: unknown): value is Campaign[] {
  return (
    Array.isArray(value) &&
    value.every((c) => typeof c?.id === 'number' && typeof c?.name === 'string')
  )
}

/** What's missing for replies and search, one sentence per model with its pull command, or null. */
export function missingModels(status: Status): string | null {
  const { ollama } = status
  const missing: [string, string][] = []
  if (!ollama.prep_model_installed) missing.push(["Prep's model", ollama.prep_model])
  // One model for both modes is named once.
  const sameAsPrep = ollama.live_model === ollama.prep_model && !ollama.prep_model_installed
  if (!ollama.live_model_installed && !sameAsPrep) missing.push(["Live's model", ollama.live_model])
  if (!ollama.embed_model_installed) missing.push(['The search model', ollama.embed_model])
  if (missing.length === 0) return null
  const lines = missing.map(
    ([what, model]) => `${what} "${model}" isn't installed (run \`ollama pull ${model}\`).`,
  )
  return `${lines.join(' ')} Or pick another in LoreIQ's Settings.`
}

/** The server's error message from a JSON error body, or a fallback. */
export function errorMessage(json: unknown, fallback: string): string {
  const detail = (json as { detail?: { message?: unknown } } | null)?.detail
  return typeof detail?.message === 'string' ? detail.message : fallback
}

/**
 * Check LoreIQ for the vault at `vaultPath`: is the server up, is Ollama, and which campaign uses
 * this vault. `chosenId` is the campaign the DM picked before, when several use the vault.
 */
export async function checkConnection(
  serverUrl: string,
  vaultPath: string | null,
  chosenId: number | null,
  get: GetJson,
): Promise<Connection> {
  const health = await checkHealth(serverUrl, get)
  if (!health.ok) return { kind: 'not-running', message: health.message }
  if (vaultPath === null) {
    return {
      kind: 'no-vault-path',
      message: "This vault isn't a folder on this Mac, so LoreIQ can't tell which campaign it is.",
    }
  }

  let status: { status: number; json: unknown }
  let found: { status: number; json: unknown }
  try {
    ;[status, found] = await Promise.all([
      get(`${serverUrl}/api/status`),
      get(`${serverUrl}/api/campaigns/for-vault?path=${encodeURIComponent(vaultPath)}`),
    ])
  } catch {
    return { kind: 'not-running', message: `LoreIQ stopped answering at ${serverUrl}.` }
  }
  if (found.status !== 200 || !isCampaignList(found.json)) {
    return {
      kind: 'error',
      message: errorMessage(found.json, `LoreIQ couldn't look up this vault (HTTP ${found.status}).`),
    }
  }
  if (status.status !== 200 || !isStatus(status.json)) {
    return { kind: 'error', message: `LoreIQ couldn't report on Ollama (HTTP ${status.status}).` }
  }

  const campaigns = found.json.map(({ id, name }) => ({ id, name }))
  const chosen =
    campaigns.length === 1 ? campaigns[0] : (campaigns.find((c) => c.id === chosenId) ?? null)

  const ollamaOff = !status.json.ollama.reachable
  if (ollamaOff && status.json.prep_provider !== 'hailiq') {
    return { kind: 'ollama-off', message: OLLAMA_OFF, campaign: chosen }
  }
  if (campaigns.length === 0) {
    return {
      kind: 'no-campaign',
      message:
        "No LoreIQ campaign uses this vault. Open LoreIQ, pick the campaign, and set this vault's folder on its Lore page.",
    }
  }
  if (chosen === null) {
    return {
      kind: 'choose',
      message: `${campaigns.length} campaigns use this vault. Pick the one to use here.`,
      campaigns,
    }
  }
  // With Ollama off no model counts as installed, so say only that it's off.
  const warning = ollamaOff ? HAILIQ_ONLY : missingModels(status.json)
  return {
    kind: 'ready',
    message: warning ?? `Connected to LoreIQ: ${chosen.name}.`,
    campaign: chosen,
    campaigns,
    warning,
  }
}

/** The status bar's short text for a state. */
export function statusBarText(connection: Connection | null): string {
  if (connection === null) return 'LoreIQ: checking…'
  switch (connection.kind) {
    case 'not-running':
      return 'LoreIQ: not running'
    case 'ollama-off':
      return 'LoreIQ: Ollama off'
    case 'no-vault-path':
    case 'no-campaign':
      return 'LoreIQ: no campaign'
    case 'choose':
      return 'LoreIQ: pick a campaign'
    case 'ready':
      return `LoreIQ: ${connection.campaign.name}${connection.warning ? ' ⚠' : ''}`
    case 'error':
      return 'LoreIQ: problem'
  }
}

/** What clicking the status bar does after the check: a notice, and for some states a next step. */
export function nextStep(connection: Connection): 'open-loreiq' | 'choose' | null {
  if (connection.kind === 'no-campaign') return 'open-loreiq'
  if (connection.kind === 'choose') return 'choose'
  return null
}
