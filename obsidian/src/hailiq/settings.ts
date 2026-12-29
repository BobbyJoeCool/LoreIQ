// HailIQ's settings as the LoreIQ server has them (#132): loading and saving, and the words for each
// choice, the same as the web app's Settings screen. Nothing is kept in the vault, and the key never
// leaves the server. No Obsidian API here, so it's tested on its own.

import type { components } from '../api/schema'
import { errorMessage } from '../connection'
import type { GetJson } from '../health'

export type ModelSettings = components['schemas']['ModelSettings']
export type HailIQState = components['schemas']['HailIQState']
export type HailIQSettings = components['schemas']['HailIQSettings']
type ModeChange = Partial<components['schemas']['ModeChange']>
type HailIQChange = components['schemas']['HailIQChange']
export type Mode = 'live' | 'prep'

/** A PUT with a JSON body that never throws on an HTTP error status; a network failure rejects. */
export type PutJson = (url: string, body: unknown) => Promise<{ status: number; json: unknown }>

/** What the section shows: the settings, or why there are none. */
export type Loaded =
  // serverUrl: where these came from, so a change never goes to another server.
  | { kind: 'ready'; serverUrl: string; settings: ModelSettings; state: HailIQState }
  | { kind: 'not-set-up'; message: string }
  | { kind: 'unavailable'; message: string }

const NOT_SET_UP =
  'HailIQ is not set up. Add HAILIQ_BASE_URL and HAILIQ_KEY to .env in the LoreIQ folder, then restart LoreIQ.'

export const PAID_REPLIES: Record<HailIQSettings['paid_replies'], { label: string; meaning: string }> = {
  free: {
    label: 'Free only',
    meaning: 'Only free models answer, so replies never cost money. If none can, Ollama answers.',
  },
  'free-first': {
    label: 'Free first',
    meaning:
      "Free models answer when they can. When none can, a paid model does, and that costs money. HailIQ has to allow paid use for LoreIQ's app, and its spending caps still apply.",
  },
  paid: {
    label: 'Paid',
    meaning:
      "Paid models answer, so every reply can cost money. HailIQ has to allow paid use for LoreIQ's app, and its spending caps still apply.",
  },
}

export const PRIVACY: Record<HailIQSettings['privacy'], { label: string; meaning: string }> = {
  open: {
    label: 'Any provider',
    meaning: "Includes free providers that may keep what's sent or train their models on it.",
  },
  'no-train': {
    label: "Only providers that don't train on it",
    meaning:
      "Only providers whose terms say they don't train on what's sent. They may still keep it for a while.",
  },
}

/**
 * Whether an answer is model settings from a LoreIQ that has HailIQ's (1.2 or later).
 *
 * @param value - The decoded JSON.
 * @returns True when the section can show it.
 */
function isModelSettings(value: unknown): value is ModelSettings {
  const hailiq = (value as { hailiq?: { confirmed?: unknown } } | null)?.hailiq
  return typeof hailiq?.confirmed === 'boolean'
}

/**
 * Whether an answer is HailIQ's state.
 *
 * @param value - The decoded JSON.
 * @returns True when the section can show it.
 */
function isHailIQState(value: unknown): value is HailIQState {
  const state = value as Partial<HailIQState> | null
  return typeof state?.state === 'string' && Array.isArray(state.aliases)
}

/**
 * Load the saved settings alone, without asking HailIQ anything.
 *
 * @param serverUrl - The LoreIQ server.
 * @param get - Makes the request.
 * @returns The settings.
 * @throws Error with a message for the DM when they can't be loaded.
 */
export async function loadSettings(serverUrl: string, get: GetJson): Promise<ModelSettings> {
  let response: { status: number; json: unknown }
  try {
    response = await get(`${serverUrl}/api/model-settings`)
  } catch {
    throw new Error(`LoreIQ isn't running at ${serverUrl}. Start it to see and change these settings.`)
  }
  const { status, json } = response
  if (status === 200 && isModelSettings(json)) return json
  // Settings without HailIQ's are an older LoreIQ's; anything else isn't settings at all.
  if (status === 200 && typeof json === 'object' && json !== null && 'prep' in json) {
    throw new Error('This LoreIQ has no HailIQ settings. Update it to 1.2 or later.')
  }
  throw new Error(errorMessage(json, `LoreIQ couldn't load its settings (HTTP ${status}).`))
}

/**
 * Load the settings, and whether HailIQ answers. Asks LoreIQ, which asks HailIQ; no notes are sent.
 *
 * @param serverUrl - The LoreIQ server.
 * @param get - Makes the requests.
 * @returns The settings, or why they can't be shown. Never throws.
 */
export async function loadHailIQ(serverUrl: string, get: GetJson): Promise<Loaded> {
  // Both at once: HailIQ may take a few seconds to say it's down.
  const asked = get(`${serverUrl}/api/hailiq`).catch(() => null)
  let settings: ModelSettings
  try {
    settings = await loadSettings(serverUrl, get)
  } catch (error) {
    return { kind: 'unavailable', message: (error as Error).message }
  }
  if (!settings.hailiq.ready) return { kind: 'not-set-up', message: NOT_SET_UP }
  const answer = await asked
  const state: HailIQState =
    answer?.status === 200 && isHailIQState(answer.json)
      ? answer.json
      : { state: 'error', message: "LoreIQ couldn't check HailIQ.", aliases: [] }
  return { kind: 'ready', serverUrl, settings, state }
}

/**
 * Save a change on the server.
 *
 * @param url - The setting's address.
 * @param change - The fields to change.
 * @param put - Makes the request.
 * @returns The whole new settings.
 * @throws Error with a message for the DM when LoreIQ refuses the change or can't be reached.
 */
async function save(url: string, change: unknown, put: PutJson): Promise<ModelSettings> {
  let response: { status: number; json: unknown }
  try {
    response = await put(url, change)
  } catch {
    throw new Error("LoreIQ isn't answering.")
  }
  if (response.status !== 200 || !isModelSettings(response.json)) {
    throw new Error(errorMessage(response.json, `LoreIQ answered HTTP ${response.status}.`))
  }
  return response.json
}

/**
 * Change who answers in a mode, or its HailIQ alias.
 *
 * @param serverUrl - The LoreIQ server.
 * @param mode - The mode.
 * @param change - The fields to change; `confirm_hailiq` agrees to notes being sent.
 * @param put - Makes the request.
 * @returns The whole new settings.
 * @throws Error with a message for the DM when it isn't saved.
 */
export const saveMode = (serverUrl: string, mode: Mode, change: ModeChange, put: PutJson) =>
  save(`${serverUrl}/api/model-settings/${mode}`, change, put)

/**
 * Change the paid replies or privacy choice for every HailIQ reply.
 *
 * @param serverUrl - The LoreIQ server.
 * @param change - The fields to change.
 * @param put - Makes the request.
 * @returns The whole new settings.
 * @throws Error with a message for the DM when it isn't saved.
 */
export const saveHailIQ = (serverUrl: string, change: HailIQChange, put: PutJson) =>
  save(`${serverUrl}/api/hailiq-settings`, change, put)

/**
 * The alias choices for a mode: HailIQ's list, with the saved alias first when it isn't on it.
 *
 * @param alias - The mode's saved alias.
 * @param state - What HailIQ answered.
 * @returns Each alias and its label, and whether HailIQ says the saved one doesn't exist.
 */
export function aliasChoices(
  alias: string,
  state: HailIQState,
): { choices: [value: string, label: string][]; missing: boolean } {
  const choices = state.aliases.map((name): [string, string] => [name, name])
  if (state.aliases.includes(alias)) return { choices, missing: false }
  // Only a list HailIQ sent can say an alias is gone.
  const missing = state.state === 'ok'
  return { choices: [[alias, missing ? `${alias} (not in HailIQ)` : alias], ...choices], missing }
}
