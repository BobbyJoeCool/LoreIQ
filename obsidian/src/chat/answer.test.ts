// Unit tests for who wrote a reply: the badge, the notice, and the editor commands' pop-up.
import { describe, expect, it, vi } from 'vitest'
import { FakeElement } from '../../test/obsidian'
import { drawAnswer, tellFallback } from './answer'
import type { Answer, ChatEvent } from './api'

type Drawn = Record<'badge' | 'hover' | 'notice', string | undefined>

/** What's drawn for an answer: the badge, its hover text, and the notice. */
function drawn(answer: Answer | null): Drawn {
  const el = new FakeElement()
  drawAnswer(el as unknown as HTMLElement, answer)
  const [badge, notice] = el.children[0]?.children ?? []
  return { badge: badge?.text, hover: badge?.attributes.get('aria-label'), notice: notice?.text }
}

describe('drawAnswer', () => {
  const cases: [string, Answer | null, Drawn][] = [
    [
      'HailIQ and its provider',
      { provider: 'hailiq', via: 'groq', model: 'groq/big' },
      { badge: 'HailIQ · groq', hover: 'Answered by groq/big', notice: undefined },
    ],
    [
      'HailIQ alone when it didn’t say more',
      { provider: 'hailiq', via: null, model: null },
      { badge: 'HailIQ', hover: undefined, notice: undefined },
    ],
    [
      'Ollama',
      { provider: 'ollama', model: 'gemma3:12b', fallback: null },
      { badge: 'Ollama', hover: 'Answered by gemma3:12b', notice: undefined },
    ],
    [
      'Ollama, and why it stepped in',
      { provider: 'ollama', model: 'm', fallback: "Can't reach HailIQ." },
      { badge: 'Ollama', hover: 'Answered by m', notice: "Ollama stepped in for HailIQ: Can't reach HailIQ." },
    ],
    ['nothing for a reply saved before v1.2', null, { badge: undefined, hover: undefined, notice: undefined }],
  ]
  it.each(cases)('shows %s', (_what, answer, expected) => {
    expect(drawn(answer)).toEqual(expected)
  })
})

describe('tellFallback', () => {
  /** A reply by `answer`. */
  async function* reply(answer: Answer | null): AsyncGenerator<ChatEvent, void, undefined> {
    yield { type: 'sources', entries: [], answer }
    yield { type: 'token', text: 'Mara' }
    yield { type: 'done' }
  }

  it('pops up once when Ollama stepped in, and passes every event on', async () => {
    const notice = vi.fn()
    const types: string[] = []
    const answer: Answer = { provider: 'ollama', model: 'm', fallback: 'HailIQ is busy.' }
    for await (const event of tellFallback(reply(answer), notice)) types.push(event.type)

    expect(types).toEqual(['sources', 'token', 'done'])
    expect(notice).toHaveBeenCalledExactlyOnceWith('Ollama stepped in for HailIQ: HailIQ is busy.')
  })

  it.each<[Answer | null]>([[{ provider: 'hailiq', via: 'groq' }], [{ provider: 'ollama' }], [null]])(
    'says nothing for %j',
    async (answer) => {
      const notice = vi.fn()
      for await (const _ of tellFallback(reply(answer), notice)) void _
      expect(notice).not.toHaveBeenCalled()
    },
  )
})
