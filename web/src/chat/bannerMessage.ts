// Which problem the status banner shows, and its exact wording (decision D16).
import type { Status } from '../api/client'
import type { ChatProblem } from './useChat'

export type Banner = { kind: string; text: string }

/** Ollama's messages often end in a period; the sentence adds its own. */
function clause(message: string): string {
  return message.trim().replace(/[.!]+$/, '')
}

/**
 * Which problem the chat's banner shows, most important first: the server, a missing campaign or
 * chat, history that didn't load, a reply that broke off, HailIQ and Ollama both failing, Ollama,
 * the Prep model, or another failure. Null when there's none.
 */
export function bannerMessage(
  status: Status | null,
  apiReachable: boolean,
  problem: ChatProblem | null,
): Banner | null {
  if (!apiReachable || problem?.code === 'api_unreachable') {
    return {
      kind: 'api-unreachable',
      text: "Can't reach the LoreIQ server. Make sure it's running, then press Retry.",
    }
  }
  if (problem?.code === 'campaign_not_found') {
    return { kind: 'campaign-missing', text: "This campaign doesn't exist any more." }
  }
  if (problem?.code === 'conversation_not_found') {
    return { kind: 'conversation-missing', text: 'This chat was deleted. Press New chat to start another.' }
  }
  if (problem?.code === 'history_unavailable') {
    return {
      kind: 'history-unavailable',
      text: `Couldn't load your last chat: ${clause(problem.message)}. A new message starts a new chat.`,
    }
  }
  if (problem?.partway) {
    return {
      kind: 'stopped-early',
      text: `The reply stopped early: ${clause(problem.message)}. Try sending again.`,
    }
  }
  // Before Ollama's own state: HailIQ and Ollama both failed, and the message says why for each.
  if (problem?.code === 'hailiq_error') {
    return { kind: 'no-answer', text: `${clause(problem.message)}. Try sending again.` }
  }
  // With Prep on HailIQ, Ollama is only the fallback: its state mustn't hold Send back.
  const needsOllama = status?.prep_provider !== 'hailiq'
  if ((needsOllama && status?.ollama.reachable === false) || problem?.code === 'ollama_unavailable') {
    return {
      kind: 'ollama-unreachable',
      text: "Can't reach Ollama. Open the Ollama app (or run `ollama serve`), then press Retry.",
    }
  }
  // The banner shows on the chat screen, so the model is Prep's.
  if ((needsOllama && status?.ollama.prep_model_installed === false) || problem?.code === 'model_not_found') {
    const model = status?.ollama.prep_model ?? 'the Prep model'
    return {
      kind: 'model-missing',
      text:
        `The Prep model "${model}" isn't installed. Pick another in Settings, or run ` +
        `\`ollama pull ${model}\`, then press Retry.`,
    }
  }
  if (problem) {
    return {
      kind: 'other',
      text: `Something went wrong talking to Ollama: ${clause(problem.message)}. Try sending again.`,
    }
  }
  return null
}
