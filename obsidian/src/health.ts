// Is the LoreIQ server at this address up? Calls /api/health, which checks nothing else.

import type { components } from './api/schema'
import { normalizeServerUrl } from './settings'

type Health = components['schemas']['Health']

/** A GET that never throws on an HTTP error status; a network failure rejects. */
export type GetJson = (url: string) => Promise<{ status: number; json: unknown }>

export type HealthCheck = { ok: true; version: string } | { ok: false; message: string }

function isHealth(value: unknown): value is Health {
  if (typeof value !== 'object' || value === null) return false
  const body = value as Record<string, unknown>
  return body.status === 'ok' && typeof body.version === 'string'
}

/** Ask the server at `serverUrl` whether it's up, and turn the answer into a plain message. */
export async function checkHealth(serverUrl: string, get: GetJson): Promise<HealthCheck> {
  let response: { status: number; json: unknown }
  try {
    response = await get(`${serverUrl}/api/health`)
  } catch {
    return {
      ok: false,
      message: `LoreIQ isn't running at ${serverUrl}. Start it with npm start in the LoreIQ folder.`,
    }
  }
  if (response.status !== 200) {
    return {
      ok: false,
      message: `${serverUrl} answered, but not like LoreIQ (HTTP ${response.status}).`,
    }
  }
  if (!isHealth(response.json)) {
    return { ok: false, message: `${serverUrl} answered, but it isn't a LoreIQ server.` }
  }
  return { ok: true, version: response.json.version }
}

/** The line the settings page shows after Test. */
export function describeHealth(health: HealthCheck): string {
  return health.ok ? `Connected to LoreIQ ${health.version}.` : health.message
}

/**
 * What Test reports for the address as typed: a validation message if it isn't a server address
 * (with no request made), otherwise the health check of that address.
 */
export async function testServerAddress(
  input: string,
  get: GetJson,
): Promise<{ ok: boolean; message: string }> {
  const check = normalizeServerUrl(input)
  if (!check.ok) return { ok: false, message: check.message }
  const health = await checkHealth(check.url, get)
  return { ok: health.ok, message: describeHealth(health) }
}
