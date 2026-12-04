// A stand-in for the LoreIQ API in unit tests: fetch is stubbed with an
// in-memory campaigns store that behaves like the real routes.
import { vi } from 'vitest'
import type { Campaign } from '../api/client'

type Call = { method: string; path: string; body: unknown }

const error = (status: number, code: string, message: string) =>
  Response.json({ detail: { code, message } }, { status })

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

export function fakeApi(initial: Campaign[] = []) {
  const state = {
    campaigns: initial.map((item) => ({ ...item })),
    calls: [] as Call[],
    /** When true, every request fails as if the server were down. */
    down: false,
    /** Requests to a path hang until released; for loading states. */
    hold: null as Promise<void> | null,
  }
  let nextId = Math.max(0, ...initial.map((item) => item.id)) + 1

  const taken = (name: string, except?: number) =>
    state.campaigns.some(
      (item) => item.id !== except && item.name.toLowerCase() === name.toLowerCase(),
    )

  const handle = (method: string, path: string, body: Record<string, string>): Response => {
    if (path === '/api/status') {
      return Response.json({
        ollama: { reachable: true, url: 'u', chat_model: 'fake-model', model_installed: true },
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
    const chat = path.match(/^\/api\/campaigns\/(\d+)\/chat$/)
    if (chat && method === 'POST') {
      const found = state.campaigns.find((item) => item.id === Number(chat[1]))
      if (!found) return error(404, 'campaign_not_found', "That campaign doesn't exist.")
      const messages = (body as unknown as { messages: { content: string }[] }).messages
      const text = `${found.name} heard: ${messages[messages.length - 1].content}`
      const lines = [{ type: 'token', text }, { type: 'done' }]
      return new Response(lines.map((item) => JSON.stringify(item)).join('\n') + '\n', {
        headers: { 'Content-Type': 'application/jsonl' },
      })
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
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 405 })
  }

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      const body = init.body ? JSON.parse(init.body as string) : undefined
      state.calls.push({ method, path: input, body })
      if (state.hold) await state.hold
      if (state.down) throw new TypeError('Failed to fetch')
      return handle(method, input, body ?? {})
    }),
  )

  return state
}
