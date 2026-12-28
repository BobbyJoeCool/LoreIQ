// Unit tests for bannerMessage: what the chat's banner says for each status.
import { describe, expect, it } from 'vitest'
import type { Status } from '../api/client'
import { bannerMessage } from './bannerMessage'
import type { ChatProblem } from './useChat'

function status(reachable: boolean, installed: boolean): Status {
  return {
    ollama: {
      reachable,
      url: 'http://localhost:11434',
      prep_model: 'gemma3:12b',
      prep_model_installed: installed,
      live_model: 'gemma3:4b',
      live_model_installed: true,
      embed_model: 'nomic-embed-text',
      embed_model_installed: true,
    },
  }
}

const healthy = status(true, true)

function problem(code: ChatProblem['code'], message: string, partway = false): ChatProblem {
  return { code, message, partway }
}

describe('bannerMessage', () => {
  it('says when the campaign was deleted', () => {
    expect(
      bannerMessage(healthy, true, problem('campaign_not_found', "This campaign doesn't exist any more.")),
    ).toEqual({ kind: 'campaign-missing', text: "This campaign doesn't exist any more." })
  })

  it('shows nothing when everything is fine', () => {
    expect(bannerMessage(healthy, true, null)).toBeNull()
  })

  it('shows nothing while the first status check is still running', () => {
    expect(bannerMessage(null, true, null)).toBeNull()
  })

  it('Ollama not reachable', () => {
    expect(bannerMessage(status(false, false), true, null)?.text).toBe(
      "Can't reach Ollama. Open the Ollama app (or run `ollama serve`), then press Retry.",
    )
  })

  it('HailIQ and Ollama both failing gives both reasons, even while Ollama is down', () => {
    const both = "Can't reach HailIQ. Ollama couldn't answer either: Can't reach Ollama."
    expect(bannerMessage(status(false, false), true, problem('hailiq_error', both))).toEqual({
      kind: 'no-answer',
      text: `${both} Try sending again.`,
    })
  })

  it.each([
    ['down', status(false, false)],
    ['missing its model', status(true, false)],
  ])('Prep on HailIQ can send while Ollama is %s', (_, found) => {
    expect(bannerMessage({ ...found, prep_provider: 'hailiq' }, true, null)).toBeNull()
  })

  it('model not installed, naming the Prep model and where to pick another', () => {
    expect(bannerMessage(status(true, false), true, null)?.text).toBe(
      'The Prep model "gemma3:12b" isn\'t installed. Pick another in Settings, or run ' +
        '`ollama pull gemma3:12b`, then press Retry.',
    )
  })

  it('a missing Live model leaves the chat alone', () => {
    const live = status(true, true)
    live.ollama.live_model_installed = false
    expect(bannerMessage(live, true, null)).toBeNull()
  })

  it('API not reachable, which outranks everything else', () => {
    const text = "Can't reach the LoreIQ server. Make sure it's running, then press Retry."
    expect(bannerMessage(null, false, null)?.text).toBe(text)
    expect(bannerMessage(healthy, true, problem('api_unreachable', 'x'))?.text).toBe(text)
  })

  it('reply broke partway, without doubling the period', () => {
    expect(bannerMessage(healthy, true, problem('ollama_error', 'Ollama stopped responding.', true))?.text).toBe(
      'The reply stopped early: Ollama stopped responding. Try sending again.',
    )
  })

  it('anything else', () => {
    expect(bannerMessage(healthy, true, problem('ollama_error', 'out of memory'))?.text).toBe(
      'Something went wrong talking to Ollama: out of memory. Try sending again.',
    )
  })

  it('a failed send explains itself even before the status refresh comes back', () => {
    expect(bannerMessage(healthy, true, problem('ollama_unavailable', 'x'))?.kind).toBe(
      'ollama-unreachable',
    )
    expect(bannerMessage(healthy, true, problem('model_not_found', 'x'))?.kind).toBe(
      'model-missing',
    )
  })

  it('a chat deleted elsewhere', () => {
    expect(bannerMessage(healthy, true, problem('conversation_not_found', 'x'))?.text).toBe(
      'This chat was deleted. Press New chat to start another.',
    )
  })

  it('a last chat that failed to load', () => {
    expect(bannerMessage(healthy, true, problem('history_unavailable', 'HTTP 500.'))?.text).toBe(
      "Couldn't load your last chat: HTTP 500. A new message starts a new chat.",
    )
  })
})
