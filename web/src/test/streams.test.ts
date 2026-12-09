// Unit tests for the stream helpers the other tests use.
import { describe, expect, it } from 'vitest'
import { byteStream, everyOffset, ndjson, streamResponse } from './streams'

async function chunksOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = []
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return chunks
    chunks.push(value)
  }
}

describe('ndjson', () => {
  it('writes one JSON object per line', () => {
    expect(ndjson([{ type: 'token', text: 'Hi' }, { type: 'done' }])).toBe(
      '{"type":"token","text":"Hi"}\n{"type":"done"}\n',
    )
  })
})

describe('byteStream', () => {
  it('sends the whole text as one chunk by default', async () => {
    const chunks = await chunksOf(byteStream('hello'))

    expect(chunks).toHaveLength(1)
    expect(new TextDecoder().decode(chunks[0])).toBe('hello')
  })

  it('splits at the given byte offsets', async () => {
    const chunks = await chunksOf(byteStream('abcdef', [2, 4]))

    expect(chunks.map((chunk) => new TextDecoder().decode(chunk))).toEqual(['ab', 'cd', 'ef'])
  })

  it('can split inside a multi-byte character', async () => {
    // "é" is two bytes in UTF-8; splitting at 2 cuts it in half.
    const chunks = await chunksOf(byteStream('Aé', [2]))

    expect(chunks.map((chunk) => chunk.length)).toEqual([2, 1])
  })

  it('ignores out-of-range and duplicate offsets', async () => {
    const chunks = await chunksOf(byteStream('abc', [-1, 1, 1, 99]))

    expect(chunks).toHaveLength(2)
  })
})

describe('streamResponse', () => {
  it('builds a streamed NDJSON response', async () => {
    const response = streamResponse(ndjson([{ type: 'done' }]), { splitAt: [3] })

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('application/x-ndjson')
    expect(await response.text()).toBe('{"type":"done"}\n')
  })

  it('can carry an error status', () => {
    expect(streamResponse('{}', { status: 503, contentType: 'application/json' }).status).toBe(503)
  })
})

describe('everyOffset', () => {
  it('lists every byte offset of the UTF-8 text', () => {
    expect(everyOffset('aé')).toEqual([0, 1, 2])
  })
})
