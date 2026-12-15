import { describe, expect, it, vi } from 'vitest'
import { checkHealth, describeHealth, type GetJson, testServerAddress } from './health'

const SERVER = 'http://127.0.0.1:8000'

function answering(status: number, json: unknown): GetJson {
  return vi.fn(async () => ({ status, json }))
}

describe('checkHealth', () => {
  it('calls /api/health on the server', async () => {
    const get = answering(200, { status: 'ok', version: '1.1.0' })
    await checkHealth(SERVER, get)
    expect(get).toHaveBeenCalledWith('http://127.0.0.1:8000/api/health')
  })

  it('reports the version when LoreIQ answers', async () => {
    const health = await checkHealth(SERVER, answering(200, { status: 'ok', version: '1.1.0' }))
    expect(health).toEqual({ ok: true, version: '1.1.0' })
    expect(describeHealth(health)).toBe('Connected to LoreIQ 1.1.0.')
  })

  it('says LoreIQ isn\'t running when nothing answers', async () => {
    const get: GetJson = async () => {
      throw new Error('ECONNREFUSED')
    }
    const health = await checkHealth(SERVER, get)
    expect(health.ok).toBe(false)
    expect(describeHealth(health)).toBe(
      "LoreIQ isn't running at http://127.0.0.1:8000. Start it with npm start in the LoreIQ folder.",
    )
  })

  it('reports an HTTP error status', async () => {
    const health = await checkHealth(SERVER, answering(404, null))
    expect(describeHealth(health)).toBe(
      'http://127.0.0.1:8000 answered, but not like LoreIQ (HTTP 404).',
    )
  })

  it.each([[null], ['<html>'], [{ status: 'ok' }], [{ status: 'down', version: '1' }]])(
    'rejects a 200 that isn\'t LoreIQ: %j',
    async (json) => {
      const health = await checkHealth(SERVER, answering(200, json))
      expect(describeHealth(health)).toBe(
        "http://127.0.0.1:8000 answered, but it isn't a LoreIQ server.",
      )
    },
  )
})

describe('testServerAddress', () => {
  it('reports an invalid address without making a request', async () => {
    const get = answering(200, { status: 'ok', version: '1.1.0' })
    expect(await testServerAddress('localhost:9000', get)).toEqual({
      ok: false,
      message: 'The address must start with http:// or https://.',
    })
    expect(get).not.toHaveBeenCalled()
  })

  it('checks the typed address, tidied', async () => {
    const get = answering(200, { status: 'ok', version: '1.1.0' })
    expect(await testServerAddress(' http://localhost:9000/ ', get)).toEqual({
      ok: true,
      message: 'Connected to LoreIQ 1.1.0.',
    })
    expect(get).toHaveBeenCalledWith('http://localhost:9000/api/health')
  })

  it('reports a failed check of a valid address', async () => {
    const result = await testServerAddress('http://localhost:9000', answering(404, null))
    expect(result).toEqual({
      ok: false,
      message: 'http://localhost:9000 answered, but not like LoreIQ (HTTP 404).',
    })
  })
})
