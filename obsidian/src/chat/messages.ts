// The chat panel's words: the problem line above the composer, and why each note was used. The
// same wording as the web app's chat.

import type { SourceReason } from './api'
import type { ChatProblem } from './session'

/** Ollama's messages often end in a period; the sentence adds its own. */
function clause(message: string): string {
  return message.trim().replace(/[.!]+$/, '')
}

/** The line shown for a chat's problem, most specific first. */
export function problemText(problem: ChatProblem): string {
  switch (problem.code) {
    case 'api_unreachable':
      return "Can't reach the LoreIQ server. Make sure it's running, then try again."
    case 'campaign_not_found':
      return "This campaign doesn't exist any more."
    case 'conversation_not_found':
      return 'This chat was deleted. Press New chat to start another.'
    case 'history_unavailable':
      return `Couldn't load your last chat: ${clause(problem.message)}. A new message starts a new chat.`
  }
  if (problem.partway) {
    return `The reply stopped early: ${clause(problem.message)}. Try sending again.`
  }
  switch (problem.code) {
    case 'ollama_unavailable':
      return "Can't reach Ollama. Open the Ollama app (or run `ollama serve`), then try again."
    case 'model_not_found':
      return `${clause(problem.message)}. Pick another in LoreIQ's Settings, or pull it with \`ollama pull\`.`
    case 'hailiq_error': // HailIQ and Ollama both failed; the message gives both reasons
      return `${clause(problem.message)}. Try sending again.`
    case 'invalid_request':
      return 'The message was rejected by the server.'
  }
  return `Something went wrong talking to Ollama: ${clause(problem.message)}. Try sending again.`
}

/** Why an entry was picked, in words. */
export function reasonText(reason: SourceReason): string {
  switch (reason.kind) {
    case 'open':
      return 'the note open in Obsidian'
    case 'named':
      return 'named in your message'
    case 'keyword':
      return 'keyword match'
    case 'meaning':
      return 'close in meaning'
    case 'linked':
      return `linked from ${reason.via}`
    case 'recap':
      return 'a session recap'
  }
}

/** The note shown when meaning search was left out, with why. */
export const searchedWithout = (note: string) => `Searched by names and keywords only: ${note}`

/** How many sources the "Used:" line names before "+N more". */
export const SOURCES_SHOWN = 5

/** The sources the "Used:" line names, and how many more there are. */
export function usedLine<T>(entries: T[]): { shown: T[]; more: number } {
  return { shown: entries.slice(0, SOURCES_SHOWN), more: Math.max(0, entries.length - SOURCES_SHOWN) }
}
