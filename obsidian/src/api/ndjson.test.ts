import { describe, expect, it } from 'vitest'
import { readJsonLines } from './ndjson'

// The reader itself is tested in web/; this checks the plugin gets the shared one.
describe('shared JSON Lines reader', () => {
  it('reads a streamed body line by line', async () => {
    const body = new Response('{"type":"token","text":"Hi"}\n{"type":"done"}').body!
    const lines: unknown[] = []
    for await (const line of readJsonLines(body)) lines.push(line)
    expect(lines).toEqual([{ type: 'token', text: 'Hi' }, { type: 'done' }])
  })
})
