import { describe, expect, it } from 'vitest'
import type { components } from './api/schema'
import { checkConnection, type Connection, missingModels, nextStep, statusBarText } from './connection'
import type { GetJson } from './health'

type Status = components['schemas']['Status']

const SERVER = 'http://127.0.0.1:8000'
const VAULT = '/Users/dm/Library/Mobile Documents/iCloud~md~obsidian/Documents/Zaonus'

function status(overrides: Partial<Status['ollama']> = {}): Status {
  return {
    ollama: {
      reachable: true,
      url: 'http://127.0.0.1:11434',
      prep_model: 'gemma3:12b',
      prep_model_installed: true,
      live_model: 'gemma3:4b',
      live_model_installed: true,
      embed_model: 'nomic-embed-text',
      embed_model_installed: true,
      ...overrides,
    },
  }
}

function campaign(id: number, name: string) {
  return {
    id,
    name,
    description: '',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    last_opened_at: null,
    lore_count: 3,
  }
}

/** A server answering each path with a status and JSON; a missing path is a network failure. */
function server(answers: Record<string, [number, unknown]>): GetJson & { calls: string[] } {
  const calls: string[] = []
  const get = async (url: string) => {
    calls.push(url)
    const path = url.slice(SERVER.length).split('?')[0]
    const answer = answers[path]
    if (!answer) throw new Error('ECONNREFUSED')
    return { status: answer[0], json: answer[1] }
  }
  return Object.assign(get, { calls })
}

const up = (campaigns: unknown[], ollama: Status = status()) =>
  server({
    '/api/health': [200, { status: 'ok', version: '1.1.0' }],
    '/api/status': [200, ollama],
    '/api/campaigns/for-vault': [200, campaigns],
  })

describe('checkConnection', () => {
  it('is ready with the one campaign that uses the vault', async () => {
    const get = up([campaign(3, 'Zaonus')])

    const connection = await checkConnection(SERVER, VAULT, null, get)

    expect(connection).toEqual({
      kind: 'ready',
      message: 'Connected to LoreIQ: Zaonus.',
      campaign: { id: 3, name: 'Zaonus' },
      campaigns: [{ id: 3, name: 'Zaonus' }],
      warning: null,
    })
    expect(statusBarText(connection)).toBe('LoreIQ: Zaonus')
  })

  it('sends the vault path encoded, spaces and tildes included', async () => {
    const get = up([campaign(3, 'Zaonus')])

    await checkConnection(SERVER, VAULT, null, get)

    const lookup = get.calls.find((url) => url.includes('for-vault'))!
    expect(new URL(lookup).searchParams.get('path')).toBe(VAULT)
  })

  it('says LoreIQ isn\'t running when nothing answers', async () => {
    const connection = await checkConnection(SERVER, VAULT, null, server({}))

    expect(connection.kind).toBe('not-running')
    expect(connection.message).toContain("LoreIQ isn't running at http://127.0.0.1:8000")
    expect(statusBarText(connection)).toBe('LoreIQ: not running')
  })

  it('says Ollama is off, keeping the campaign it found', async () => {
    const connection = await checkConnection(
      SERVER,
      VAULT,
      null,
      up([campaign(3, 'Zaonus')], status({ reachable: false })),
    )

    expect(connection).toMatchObject({ kind: 'ollama-off', campaign: { id: 3, name: 'Zaonus' } })
    expect(connection.message).toContain("Can't reach Ollama")
    expect(statusBarText(connection)).toBe('LoreIQ: Ollama off')
  })

  it('is ready with a warning when Prep is on HailIQ and Ollama is off', async () => {
    const off = { reachable: false, prep_model_installed: false, embed_model_installed: false }
    const connection = await checkConnection(
      SERVER,
      VAULT,
      null,
      up([campaign(3, 'Zaonus')], { ...status(off), prep_provider: 'hailiq' }),
    )

    expect(connection).toMatchObject({ kind: 'ready', campaign: { id: 3, name: 'Zaonus' } })
    expect(connection.message).toContain("Replies are set to come from HailIQ, but Ollama isn't running.")
    expect(connection.message).not.toContain('ollama pull')
    expect(statusBarText(connection)).toBe('LoreIQ: Zaonus ⚠')
  })

  it('says Ollama is off when only Live is on HailIQ, which the plugin never uses', async () => {
    const connection = await checkConnection(
      SERVER,
      VAULT,
      null,
      up([campaign(3, 'Zaonus')], { ...status({ reachable: false }), live_provider: 'hailiq' }),
    )

    expect(connection.kind).toBe('ollama-off')
  })

  it('says no campaign uses the vault, and offers to open LoreIQ', async () => {
    const connection = await checkConnection(SERVER, VAULT, null, up([]))

    expect(connection.kind).toBe('no-campaign')
    expect(connection.message).toContain('No LoreIQ campaign uses this vault')
    expect(statusBarText(connection)).toBe('LoreIQ: no campaign')
    expect(nextStep(connection)).toBe('open-loreiq')
  })

  it('asks which campaign when several use the vault', async () => {
    const connection = await checkConnection(
      SERVER,
      VAULT,
      null,
      up([campaign(3, 'Zaonus'), campaign(5, 'Zaonus (test)')]),
    )

    expect(connection).toMatchObject({
      kind: 'choose',
      message: '2 campaigns use this vault. Pick the one to use here.',
      campaigns: [
        { id: 3, name: 'Zaonus' },
        { id: 5, name: 'Zaonus (test)' },
      ],
    })
    expect(statusBarText(connection)).toBe('LoreIQ: pick a campaign')
    expect(nextStep(connection)).toBe('choose')
  })

  it('uses the campaign picked before when several use the vault', async () => {
    const connection = await checkConnection(
      SERVER,
      VAULT,
      5,
      up([campaign(3, 'Zaonus'), campaign(5, 'Zaonus (test)')]),
    )

    expect(connection).toMatchObject({
      kind: 'ready',
      campaign: { id: 5 },
      campaigns: [{ id: 3 }, { id: 5 }],
    })
  })

  it('asks again when the campaign picked before no longer uses the vault', async () => {
    const connection = await checkConnection(
      SERVER,
      VAULT,
      9,
      up([campaign(3, 'Zaonus'), campaign(5, 'Zaonus (test)')]),
    )

    expect(connection.kind).toBe('choose')
  })

  it('ignores a picked campaign when only one uses the vault', async () => {
    const connection = await checkConnection(SERVER, VAULT, 9, up([campaign(3, 'Zaonus')]))

    expect(connection).toMatchObject({ kind: 'ready', campaign: { id: 3 } })
  })

  it('is ready with a warning when a model is missing', async () => {
    const connection = await checkConnection(
      SERVER,
      VAULT,
      null,
      up([campaign(3, 'Zaonus')], status({ live_model_installed: false })),
    )

    expect(connection).toMatchObject({ kind: 'ready', campaign: { id: 3 } })
    expect(connection.message).toBe(
      'Live\'s model "gemma3:4b" isn\'t installed (run `ollama pull gemma3:4b`). Or pick another in LoreIQ\'s Settings.',
    )
    expect(statusBarText(connection)).toBe('LoreIQ: Zaonus ⚠')
  })

  it('can\'t tell the campaign without a vault folder', async () => {
    const connection = await checkConnection(SERVER, null, null, up([campaign(3, 'Zaonus')]))

    expect(connection.kind).toBe('no-vault-path')
    expect(statusBarText(connection)).toBe('LoreIQ: no campaign')
  })

  it('reports the server\'s message when the lookup fails', async () => {
    const get = server({
      '/api/health': [200, { status: 'ok', version: '1.1.0' }],
      '/api/status': [200, status()],
      '/api/campaigns/for-vault': [
        400,
        { detail: { code: 'vault_path_not_absolute', message: "Send the vault folder's full path." } },
      ],
    })

    const connection = await checkConnection(SERVER, VAULT, null, get)

    expect(connection).toEqual({ kind: 'error', message: "Send the vault folder's full path." })
    expect(statusBarText(connection)).toBe('LoreIQ: problem')
  })

  it('reports an older LoreIQ without the lookup', async () => {
    const get = server({
      '/api/health': [200, { status: 'ok', version: '1.0.0' }],
      '/api/status': [200, status()],
      '/api/campaigns/for-vault': [422, { detail: [{ msg: 'not an int' }] }],
    })

    const connection = await checkConnection(SERVER, VAULT, null, get)

    expect(connection).toEqual({
      kind: 'error',
      message: "LoreIQ couldn't look up this vault (HTTP 422).",
    })
  })

  it('says LoreIQ stopped answering when it goes down mid-check', async () => {
    const get = server({ '/api/health': [200, { status: 'ok', version: '1.1.0' }] })

    const connection = await checkConnection(SERVER, VAULT, null, get)

    expect(connection).toEqual({
      kind: 'not-running',
      message: 'LoreIQ stopped answering at http://127.0.0.1:8000.',
    })
  })
})

describe('missingModels', () => {
  it('is null when every model is installed', () => {
    expect(missingModels(status())).toBeNull()
  })

  it('names each missing model with its pull command', () => {
    expect(
      missingModels(status({ prep_model_installed: false, embed_model_installed: false })),
    ).toBe(
      'Prep\'s model "gemma3:12b" isn\'t installed (run `ollama pull gemma3:12b`).' +
        ' The search model "nomic-embed-text" isn\'t installed (run `ollama pull nomic-embed-text`).' +
        " Or pick another in LoreIQ's Settings.",
    )
  })

  it('names one model used by both modes once', () => {
    const message = missingModels(
      status({
        prep_model: 'gemma3:4b',
        prep_model_installed: false,
        live_model: 'gemma3:4b',
        live_model_installed: false,
      }),
    )

    expect(message).toBe(
      'Prep\'s model "gemma3:4b" isn\'t installed (run `ollama pull gemma3:4b`). Or pick another in LoreIQ\'s Settings.',
    )
  })
})

describe('statusBarText and nextStep', () => {
  it('shows checking before the first check finishes', () => {
    expect(statusBarText(null)).toBe('LoreIQ: checking…')
  })

  it.each<[Connection]>([
    [{ kind: 'not-running', message: '' }],
    [{ kind: 'ollama-off', message: '', campaign: null }],
    [{ kind: 'error', message: '' }],
    [{ kind: 'ready', message: '', campaign: { id: 1, name: 'Z' }, campaigns: [], warning: null }],
  ])('has no next step for %j', (connection) => {
    expect(nextStep(connection)).toBeNull()
  })
})
