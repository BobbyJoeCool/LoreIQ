import { describe, expect, it, vi } from 'vitest'
import { ChatError, type ChatEvent } from '../chat/api'
import { EditFlow, type FlowDeps, MAX_REQUEST } from './flow'
import { editTarget } from './proposal'

const NOTE = '# Borin\n\nThe smith.\n\n- He owes the guild.\n'
const AFTER = '# Borin Ironhand\n\nThe smith.\n\n- He owes the guild.\n- The mayor wants him gone.\n'

function reply(text: string) {
  return async function* (): AsyncGenerator<ChatEvent> {
    yield { type: 'sources', entries: [], search_note: null }
    yield { type: 'token', text }
    yield { type: 'done' }
  }
}

function setup(open: FlowDeps['open'] = reply(AFTER), applied: 'applied' | 'stale' = 'applied') {
  const deps = {
    open: vi.fn(open),
    apply: vi.fn(async () => applied),
    notice: vi.fn(),
    onFailure: vi.fn(),
  }
  return { flow: new EditFlow(editTarget(NOTE, 0, 0), deps), deps }
}

describe('EditFlow', () => {
  it('asks with the trimmed request, then shows every change ticked', async () => {
    const { flow, deps } = setup()

    await flow.submit('  add a rumor about the mayor ')

    expect(deps.open).toHaveBeenCalledWith('add a rumor about the mayor', expect.any(AbortSignal))
    expect(flow.state.stage).toBe('review')
    expect(flow.state.stage === 'review' && flow.state.keep).toEqual([true, true])
  })

  it('says when Ollama stepped in for HailIQ', async () => {
    const { flow, deps } = setup(async function* () {
      const answer = { provider: 'ollama', model: 'm', fallback: 'HailIQ is busy.' } as const
      yield { type: 'sources', entries: [], answer }
      yield { type: 'token', text: AFTER }
      yield { type: 'done' }
    })

    await flow.submit('add a rumor')

    expect(flow.state.stage).toBe('review')
    expect(deps.notice).toHaveBeenCalledExactlyOnceWith('Ollama stepped in for HailIQ: HailIQ is busy.')
  })

  it('asks with nothing typed only when the request is optional, as filling a template is', async () => {
    const { flow, deps } = setup()
    await flow.submit('   ')
    expect(deps.open).not.toHaveBeenCalled()
    expect(flow.state.stage).toBe('ask')

    const optional = new EditFlow(editTarget(NOTE, 0, 0), { ...deps, requestOptional: true })
    await optional.submit('   ')
    expect(deps.open).toHaveBeenCalledWith('', expect.any(AbortSignal))
    expect(optional.state.stage).toBe('review')
    await optional.submit('x'.repeat(MAX_REQUEST + 1))
    expect(deps.open).toHaveBeenCalledTimes(1)
  })

  it('applies only the ticked changes and says how many', async () => {
    const { flow, deps } = setup()
    await flow.submit('add a rumor')

    flow.toggle(0, false)
    await flow.accept()

    expect(deps.apply).toHaveBeenCalledWith(expect.anything(), [false, true])
    expect(deps.notice).toHaveBeenCalledWith('Made 1 of 2 changes.')
    expect(flow.state.stage).toBe('closed')
  })

  it('says when every change was made', async () => {
    const { flow, deps } = setup()
    await flow.submit('add a rumor')

    await flow.accept()

    expect(deps.notice).toHaveBeenCalledWith('Made the 2 changes.')
  })

  it('does nothing on Accept with no change ticked', async () => {
    const { flow, deps } = setup()
    await flow.submit('add a rumor')
    flow.toggle(0, false)
    flow.toggle(1, false)

    await flow.accept()

    expect(deps.apply).not.toHaveBeenCalled()
    expect(flow.state.stage).toBe('review')
  })

  it('Reject changes nothing', async () => {
    const { flow, deps } = setup()
    await flow.submit('add a rumor')

    flow.reject()

    expect(deps.apply).not.toHaveBeenCalled()
    expect(flow.state.stage).toBe('closed')
  })

  it('tells the DM to ask again when the note changed meanwhile', async () => {
    const { flow, deps } = setup(reply(AFTER), 'stale')
    await flow.submit('add a rumor')

    await flow.accept()

    expect(deps.notice).toHaveBeenCalledWith('The note changed after you asked, so nothing was changed. Ask again.')
  })

  it('goes back to the question when nothing would change', async () => {
    const { flow } = setup(reply(NOTE))

    await flow.submit('make it better')

    expect(flow.state).toEqual({
      stage: 'ask',
      message: 'The Co-DM proposed no changes. Ask again with a sharper request.',
    })
  })

  it('goes back to the question, saying why, when the request fails', async () => {
    const { flow, deps } = setup(async function* () {
      yield* []
      throw new ChatError('ollama_unavailable', 'down')
    })

    await flow.submit('add a rumor')

    expect(flow.state.stage === 'ask' && flow.state.message).toContain("Can't reach Ollama")
    expect(flow.request).toBe('add a rumor')
    expect(deps.onFailure).toHaveBeenCalled()
  })

  it('Stop goes back to the question', async () => {
    const { flow } = setup((_request, signal) =>
      (async function* (): AsyncGenerator<ChatEvent> {
        await new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), { name: 'AbortError' }))),
        )
        yield { type: 'done' }
      })(),
    )

    const running = flow.submit('add a rumor')
    expect(flow.state.stage).toBe('writing')
    flow.stop()
    await running

    expect(flow.state).toEqual({ stage: 'ask', message: 'Stopped. Change the request or ask again.' })
  })

  it('closing while writing stops the request', async () => {
    let seen: AbortSignal | null = null
    const { flow } = setup((_request, signal) => {
      seen = signal
      return (async function* (): AsyncGenerator<ChatEvent> {
        await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
        yield { type: 'done' }
      })()
    })

    const running = flow.submit('add a rumor')
    flow.close()
    await running

    expect(seen!.aborted).toBe(true)
    expect(flow.state.stage).toBe('closed')
  })

  it.each([[''], ['   '], ['x'.repeat(MAX_REQUEST + 1)]])('ignores the request %j', async (request) => {
    const { flow, deps } = setup()

    await flow.submit(request)

    expect(deps.open).not.toHaveBeenCalled()
  })
})
