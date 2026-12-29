// Who wrote a reply (#133): the badge and fallback notice under a chat reply, worded as in the web
// app, and the pop-up for the commands that write into a note, which have no reply to put them under.

import type { Answer, ChatEvent } from './api'

/**
 * Why Ollama answered instead of HailIQ.
 *
 * @param answer - Who wrote the reply, if known.
 * @returns The notice, or null when nothing stepped in.
 */
export function fallbackText(answer: Answer | null | undefined): string | null {
  return answer?.fallback ? `Ollama stepped in for HailIQ: ${answer.fallback}` : null
}

/**
 * Draw the badge and, after a fallback, the notice.
 *
 * @param el - The element to add them to.
 * @param answer - Who wrote the reply; null for one saved before v1.2, which adds nothing.
 */
export function drawAnswer(el: HTMLElement, answer: Answer | null): void {
  if (!answer) return
  const provider = answer.provider === 'hailiq' ? 'HailIQ' : 'Ollama'
  const line = el.createDiv({ cls: 'loreiq-answer' })
  const badge = line.createSpan({
    cls: 'loreiq-answer-badge',
    text: answer.via ? `${provider} · ${answer.via}` : provider,
  })
  // The model's name can be long, so it shows on hover.
  if (answer.model) badge.setAttribute('aria-label', `Answered by ${answer.model}`)
  const notice = fallbackText(answer)
  if (notice) line.createSpan({ text: notice })
}

/**
 * Pass a reply's events on unchanged, popping up a notice if Ollama stepped in for HailIQ.
 *
 * @param events - The reply.
 * @param notice - Shows a pop-up.
 * @yields Each event.
 * @throws Whatever the reply throws.
 */
export async function* tellFallback(
  events: AsyncIterable<ChatEvent>,
  notice: (message: string) => void,
): AsyncGenerator<ChatEvent, void, undefined> {
  for await (const event of events) {
    const message = event.type === 'sources' ? fallbackText(event.answer) : null
    if (message) notice(message)
    yield event
  }
}
