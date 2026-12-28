import { describe, expect, it } from 'vitest'
import { problemText, reasonText, searchedWithout, usedLine } from './messages'

describe('problemText', () => {
  it.each([
    ['api_unreachable', 'x', false, "Can't reach the LoreIQ server. Make sure it's running, then try again."],
    ['campaign_not_found', 'x', false, "This campaign doesn't exist any more."],
    ['conversation_not_found', 'x', false, 'This chat was deleted. Press New chat to start another.'],
    ['history_unavailable', 'HTTP 500.', false, "Couldn't load your last chat: HTTP 500. A new message starts a new chat."],
    ['ollama_error', 'boom.', true, 'The reply stopped early: boom. Try sending again.'],
    ['ollama_unavailable', 'x', false, "Can't reach Ollama. Open the Ollama app (or run `ollama serve`), then try again."],
    ['model_not_found', 'The model "x" is not installed.', false, 'The model "x" is not installed. Pick another in LoreIQ\'s Settings, or pull it with `ollama pull`.'],
    ['hailiq_error', "Can't reach HailIQ. Ollama couldn't answer either: boom.", false, "Can't reach HailIQ. Ollama couldn't answer either: boom. Try sending again."],
    ['invalid_request', 'x', false, 'The message was rejected by the server.'],
    ['api_error', 'HTTP 500!', false, 'Something went wrong talking to Ollama: HTTP 500. Try sending again.'],
  ] as const)('%s', (code, message, partway, text) => {
    expect(problemText({ code, message, partway })).toBe(text)
  })
})

describe('reasonText', () => {
  it.each([
    [{ kind: 'open', via: null }, 'the note open in Obsidian'],
    [{ kind: 'named', via: null }, 'named in your message'],
    [{ kind: 'keyword', via: null }, 'keyword match'],
    [{ kind: 'meaning', via: null }, 'close in meaning'],
    [{ kind: 'linked', via: 'Borin' }, 'linked from Borin'],
    [{ kind: 'recap', via: null }, 'a session recap'],
  ] as const)('%j', (reason, text) => {
    expect(reasonText(reason)).toBe(text)
  })
})

describe('usedLine and searchedWithout', () => {
  it('names up to five sources, then counts the rest', () => {
    expect(usedLine([1, 2, 3])).toEqual({ shown: [1, 2, 3], more: 0 })
    expect(usedLine([1, 2, 3, 4, 5, 6, 7])).toEqual({ shown: [1, 2, 3, 4, 5], more: 2 })
  })

  it('says why meaning search was left out', () => {
    expect(searchedWithout("Can't reach Ollama.")).toBe("Searched by names and keywords only: Can't reach Ollama.")
  })
})
