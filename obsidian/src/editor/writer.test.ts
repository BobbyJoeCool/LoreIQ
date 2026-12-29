import { undo } from '@codemirror/commands'
import { describe, expect, it, vi } from 'vitest'
import { testEditor } from '../../test/editor'
import { Writer, type WriterDeps } from './writer'

const SERVER = 'http://127.0.0.1:8000'
const NOTE = 'People/Borin Ironhand.md'
const zaonus = { id: 3, name: 'Zaonus' }

function lines(...events: unknown[]): string {
  return events.map((event) => JSON.stringify(event)).join('\n') + '\n'
}

const SOURCES = { type: 'sources', entries: [], search_note: null }
const reply = (...pieces: string[]) =>
  lines(SOURCES, ...pieces.map((text) => ({ type: 'token', text })), { type: 'done' })

function setup(respond: () => Response | Promise<Response>, campaign: typeof zaonus | null = zaonus) {
  const fetchFn = vi.fn(async () => respond())
  const deps = {
    serverUrl: () => SERVER,
    campaign: () => campaign,
    explain: vi.fn(),
    notice: vi.fn(),
    onFailure: vi.fn(),
    fetchFn: fetchFn as unknown as typeof fetch,
  } satisfies WriterDeps
  const sent = () => {
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    return { url, body: JSON.parse(init.body as string) }
  }
  return { writer: new Writer(deps), deps, fetchFn, sent }
}

describe('Continue here', () => {
  it('sends the text before the cursor with the note as focus, and writes the reply there', async () => {
    const { writer, sent } = setup(() => new Response(reply('walks ', 'the sea wall.')))
    const editor = testEditor('Every dawn he| Later.')

    await writer.continueHere(editor, NOTE)

    expect(sent()).toEqual({
      url: `${SERVER}/api/campaigns/3/continue`,
      body: { text: 'Every dawn he', focus_file: NOTE },
    })
    expect(editor.text).toBe('Every dawn he walks the sea wall. Later.')
  })

  it('is taken out by one undo', async () => {
    const { writer } = setup(() => new Response(reply('walks ', 'the ', 'sea wall.')))
    const editor = testEditor('Every dawn he|')

    await writer.continueHere(editor, NOTE)
    undo(editor)

    expect(editor.text).toBe('Every dawn he')
  })

  it('says when Ollama stepped in for HailIQ, and adds only the reply to the note', async () => {
    const answer = { provider: 'ollama', model: 'm', fallback: "Can't reach HailIQ." }
    const events = lines({ ...SOURCES, answer }, { type: 'token', text: ' walks.' }, { type: 'done' })
    const { writer, deps } = setup(() => new Response(events))
    const editor = testEditor('Every dawn he|')

    await writer.continueHere(editor, NOTE)

    expect(editor.text).toBe('Every dawn he walks.')
    expect(deps.notice).toHaveBeenCalledExactlyOnceWith("Ollama stepped in for HailIQ: Can't reach HailIQ.")
  })

  it('sends only the last 2,000 characters', async () => {
    const { writer, sent } = setup(() => new Response(reply('x')))
    const editor = testEditor(`${'line of notes\n'.repeat(400)}The end|`)

    await writer.continueHere(editor, NOTE)

    expect(sent().body.text.length).toBeLessThanOrEqual(2000)
    expect(sent().body.text.endsWith('The end')).toBe(true)
  })

  it('asks for text first in an empty note, sending nothing', async () => {
    const { writer, deps, fetchFn } = setup(() => new Response(reply('x')))
    const editor = testEditor('  \n|')

    await writer.continueHere(editor, NOTE)

    expect(fetchFn).not.toHaveBeenCalled()
    expect(deps.notice).toHaveBeenCalledWith(expect.stringContaining('Write something first'))
  })

  it('leaves focus_file out for a note with no path', async () => {
    const { writer, sent } = setup(() => new Response(reply('x')))

    await writer.continueHere(testEditor('Text|'), null)

    expect(sent().body).toEqual({ text: 'Text' })
  })
})

describe('quick buttons', () => {
  it('asks with the Prep prompt, unsaved, and puts the reply on its own lines at the cursor', async () => {
    const { writer, sent } = setup(() => new Response(reply('1. Mara\n', '2. Tobin')))
    const editor = testEditor('## Ideas|')

    await writer.quick(editor, 'npc', NOTE)

    expect(sent()).toEqual({
      url: `${SERVER}/api/campaigns/3/quick/npc`,
      body: { input: '', mode: 'prep', save: false, focus_file: NOTE },
    })
    expect(editor.text).toBe('## Ideas\n\n1. Mara\n2. Tobin')
  })

  it('sends the selection as the context and writes after it, leaving it in place', async () => {
    const { writer, sent } = setup(() => new Response(reply('A rumor.')))
    const editor = testEditor('Notes: [the smith\nof Brinemoor] end')

    await writer.quick(editor, 'rumor', NOTE)

    expect(sent().body.input).toBe('the smith of Brinemoor')
    expect(editor.text).toBe('Notes: the smith\nof Brinemoor\n\nA rumor. end')
  })

  it('is taken out by one undo', async () => {
    const { writer } = setup(() => new Response(reply('1. Mara\n', '2. Tobin')))
    const editor = testEditor('Ideas\n\n|')

    await writer.quick(editor, 'npc', NOTE)
    undo(editor)

    expect(editor.text).toBe('Ideas\n\n')
  })
})

describe('failures', () => {
  it('a refused request inserts nothing and says why', async () => {
    const { writer, deps } = setup(
      () =>
        new Response(JSON.stringify({ detail: { code: 'ollama_unavailable', message: 'no' } }), {
          status: 503,
        }),
    )
    const editor = testEditor('Every dawn he|')

    await writer.continueHere(editor, NOTE)

    expect(editor.text).toBe('Every dawn he')
    expect(deps.notice).toHaveBeenCalledWith(expect.stringContaining("Can't reach Ollama"))
    expect(deps.onFailure).toHaveBeenCalled()
  })

  it('a reply that breaks off takes its text back out and says nothing was added', async () => {
    const { writer, deps } = setup(
      () =>
        new Response(
          lines(SOURCES, { type: 'token', text: 'walks ' }, { type: 'error', code: 'ollama_error', message: 'boom' }),
        ),
    )
    const editor = testEditor('Every dawn he|')

    await writer.continueHere(editor, NOTE)

    expect(editor.text).toBe('Every dawn he')
    expect(deps.notice).toHaveBeenCalledWith('The reply broke off: boom. Nothing was added to the note.')
    expect(undo(editor)).toBe(false)
  })

  it('an unreachable server inserts nothing', async () => {
    const { writer, deps } = setup(() => {
      throw new TypeError('Failed to fetch')
    })
    const editor = testEditor('Ideas|')

    await writer.quick(editor, 'npc', NOTE)

    expect(editor.text).toBe('Ideas')
    expect(deps.notice).toHaveBeenCalledWith(expect.stringContaining("Can't reach the LoreIQ server"))
  })

  it('keeps what the DM typed while waiting when the request then fails', async () => {
    let answer!: (response: Response) => void
    const { writer, fetchFn } = setup(() => new Response(''))
    fetchFn.mockImplementation((() => new Promise<Response>((resolve) => (answer = resolve))) as never)
    const editor = testEditor('Every dawn he|')

    const running = writer.continueHere(editor, NOTE)
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled())
    editor.dispatch({ changes: { from: 13, insert: ' sleeps' } })
    answer(new Response(lines(SOURCES, { type: 'token', text: 'walks' }, { type: 'error', code: 'ollama_error', message: 'boom' })))
    await running

    expect(editor.text).toBe('Every dawn he sleeps')
  })

  it('stops and says so when the DM edits inside the text as it streams', async () => {
    let seen: AbortSignal | null = null
    const { writer, deps, fetchFn } = setup(() => new Response(''))
    fetchFn.mockImplementation(((_url: string, init: RequestInit) => {
      const signal = init.signal as AbortSignal
      seen = signal
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(lines(SOURCES, { type: 'token', text: 'walks' })))
          signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')))
        },
      })
      return Promise.resolve(new Response(body))
    }) as never)
    const editor = testEditor('He|')

    const running = writer.continueHere(editor, NOTE)
    await vi.waitFor(() => expect(editor.text).toBe('He walks'))
    editor.dispatch({ changes: { from: 5, insert: '!' } })
    await running

    expect(seen!.aborted).toBe(true)
    expect(editor.text).toBe('He wa!lks')
    expect(deps.notice).toHaveBeenCalledWith(expect.stringContaining('the note changed inside its text'))
    expect(writer.busy).toBe(false)
  })

  it('spaces the reply by the note as it is when text arrives, not when the command started', async () => {
    let answer!: (response: Response) => void
    const { writer, fetchFn } = setup(() => new Response(''))
    fetchFn.mockImplementation((() => new Promise<Response>((resolve) => (answer = resolve))) as never)
    const editor = testEditor('Every dawn he |')

    const running = writer.continueHere(editor, NOTE)
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled())
    editor.dispatch({ changes: { from: 13, to: 14 } })
    answer(new Response(reply('walks.')))
    await running

    expect(editor.text).toBe('Every dawn he walks.')
  })

  it("starts a quick reply on its own lines after text the DM typed while waiting", async () => {
    let answer!: (response: Response) => void
    const { writer, fetchFn } = setup(() => new Response(''))
    fetchFn.mockImplementation((() => new Promise<Response>((resolve) => (answer = resolve))) as never)
    const editor = testEditor('Ideas\n\n|')

    const running = writer.quick(editor, 'npc', NOTE)
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled())
    editor.dispatch({ changes: { from: 7, insert: 'More' } })
    answer(new Response(reply('1. Mara')))
    await running

    expect(editor.text).toBe('Ideas\n\nMore\n\n1. Mara')
  })

  it("explains instead of sending when there's no campaign to ask in", async () => {
    const { writer, deps, fetchFn } = setup(() => new Response(reply('x')), null)

    await writer.quick(testEditor('Ideas|'), 'npc', NOTE)

    expect(fetchFn).not.toHaveBeenCalled()
    expect(deps.explain).toHaveBeenCalled()
  })
})

describe('Stop and one reply at a time', () => {
  /** A reply that sends one piece, then waits until Stop aborts it. */
  function hanging(signalSeen: (signal: AbortSignal) => void) {
    return (_url: string, init: RequestInit) => {
      const signal = init.signal as AbortSignal
      signalSeen(signal)
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(lines(SOURCES, { type: 'token', text: 'walks' })))
          signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')))
        },
      })
      return Promise.resolve(new Response(body))
    }
  }

  it('Stop keeps what arrived, as one undo step', async () => {
    let seen: AbortSignal | null = null
    const { writer, fetchFn } = setup(() => new Response(''))
    fetchFn.mockImplementation(hanging((signal) => (seen = signal)) as never)
    const editor = testEditor('Every dawn he|')

    const running = writer.continueHere(editor, NOTE)
    await vi.waitFor(() => expect(editor.text).toBe('Every dawn he walks'))
    expect(writer.busy).toBe(true)
    writer.stop()
    await running

    expect(seen!.aborted).toBe(true)
    expect(writer.busy).toBe(false)
    expect(editor.text).toBe('Every dawn he walks')
    undo(editor)
    expect(editor.text).toBe('Every dawn he')
  })

  it('unloading keeps what arrived as one undo step, stops the request and writes nothing more', async () => {
    let seen: AbortSignal | null = null
    const { writer, fetchFn } = setup(() => new Response(''))
    fetchFn.mockImplementation(hanging((signal) => (seen = signal)) as never)
    const editor = testEditor('Every dawn he|')

    const running = writer.continueHere(editor, NOTE)
    await vi.waitFor(() => expect(editor.text).toBe('Every dawn he walks'))
    writer.dispose()
    await running

    expect(seen!.aborted).toBe(true)
    expect(writer.busy).toBe(false)
    expect(editor.text).toBe('Every dawn he walks')
    undo(editor)
    expect(editor.text).toBe('Every dawn he')
  })

  it('unloading with nothing running does nothing', () => {
    const { writer } = setup(() => new Response(''))

    expect(() => writer.dispose()).not.toThrow()
  })

  it('a second command while one is writing is refused', async () => {
    const { writer, deps, fetchFn } = setup(() => new Response(''))
    fetchFn.mockImplementation(hanging(() => {}) as never)
    const editor = testEditor('Every dawn he|')

    const running = writer.continueHere(editor, NOTE)
    await vi.waitFor(() => expect(writer.busy).toBe(true))
    await writer.quick(editor, 'npc', NOTE)

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(deps.notice).toHaveBeenCalledWith(expect.stringContaining('already writing'))
    writer.stop()
    await running
  })
})
