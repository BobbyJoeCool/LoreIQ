import * as obsidian from 'obsidian'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LoreIQPlugin from './main'

function plugin(): LoreIQPlugin {
  return new (LoreIQPlugin as unknown as new () => LoreIQPlugin)()
}

afterEach(() => vi.restoreAllMocks())

describe('LoreIQPlugin', () => {
  it('loads saved settings, falling back to the default', async () => {
    const p = plugin()
    vi.spyOn(p, 'loadData').mockResolvedValue({ serverUrl: 'http://localhost:9000/' })
    await p.onload()
    expect(p.settings).toEqual({ serverUrl: 'http://localhost:9000' })
  })

  it('getJson returns the status and JSON without throwing on an error status', async () => {
    const request = vi
      .spyOn(obsidian, 'requestUrl')
      .mockResolvedValue({ status: 503, json: { detail: 'down' } } as never)
    expect(await plugin().getJson('http://x/api/health')).toEqual({
      status: 503,
      json: { detail: 'down' },
    })
    expect(request).toHaveBeenCalledWith({ url: 'http://x/api/health', method: 'GET', throw: false })
  })

  it('getJson returns null JSON when the body is not JSON', async () => {
    const response = {
      status: 200,
      get json(): unknown {
        throw new SyntaxError('Unexpected token <')
      },
    }
    vi.spyOn(obsidian, 'requestUrl').mockResolvedValue(response as never)
    expect(await plugin().getJson('http://x/')).toEqual({ status: 200, json: null })
  })
})
