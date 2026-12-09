// Unit tests for readJsonLines, however the stream's bytes are split.
import { describe, expect, it } from 'vitest'
import { byteStream, everyOffset, ndjson } from '../test/streams'
import { readJsonLines, StreamParseError } from './ndjson'

async function readAll(stream: ReadableStream<Uint8Array>): Promise<unknown[]> {
  const values: unknown[] = []
  for await (const value of readJsonLines(stream)) values.push(value)
  return values
}

const events = [
  { type: 'token', text: 'Café ' },
  { type: 'token', text: 'Ælfric the 🐉 tamer' },
  { type: 'done' },
]
const text = ndjson(events)

describe('readJsonLines', () => {
  it('reads one value per line', async () => {
    expect(await readAll(byteStream(text))).toEqual(events)
  })

  it('gives the same result however the bytes are split, even inside a character', async () => {
    for (const offset of everyOffset(text)) {
      expect(await readAll(byteStream(text, [offset])), `split at ${offset}`).toEqual(events)
    }
  })

  it('handles a stream split into single bytes', async () => {
    expect(await readAll(byteStream(text, everyOffset(text)))).toEqual(events)
  })

  it('skips blank lines', async () => {
    expect(await readAll(byteStream('\n{"a":1}\n\n  \n{"b":2}\n'))).toEqual([{ a: 1 }, { b: 2 }])
  })

  it('reads a last line with no trailing newline', async () => {
    expect(await readAll(byteStream('{"a":1}\n{"b":2}'))).toEqual([{ a: 1 }, { b: 2 }])
  })

  it('yields nothing for an empty stream', async () => {
    expect(await readAll(byteStream(''))).toEqual([])
  })

  it('throws on a line that is not JSON', async () => {
    await expect(readAll(byteStream('{"a":1}\nnot json\n'))).rejects.toBeInstanceOf(
      StreamParseError,
    )
  })

  it('cancels the stream when the reader stops early', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('{"n":1}\n'))
      },
      cancel() {
        cancelled = true
      },
    })

    for await (const value of readJsonLines(stream)) {
      expect(value).toEqual({ n: 1 })
      break
    }

    expect(cancelled).toBe(true)
  })
})
