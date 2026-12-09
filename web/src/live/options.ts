// A quick-button reply split into its numbered options, so each can be read at a
// glance and expanded on its own. Matches the eval set's reading of a reply:
// "1.", "2)", "**3.**", "### 1." or "Option 2:" at the start of a line.
import type { QuickButton } from '../api/client'

const OPTION = /^ ?(?:#{1,6} +)?(?:\*\*|__)?(?:option +)?(\d{1,2})[.):](?:\*\*|__)? */i

export type ParsedReply = {
  /** Text before the first option (a model that ignored "no introduction"). */
  intro: string
  options: string[]
}

/** Split a reply into its intro and its numbered options, each option keeping the lines under it. */
export function parseOptions(reply: string): ParsedReply {
  const intro: string[] = []
  const options: string[][] = []
  for (const line of reply.split('\n')) {
    const match = OPTION.exec(line)
    if (match) options.push([line.slice(match[0].length)])
    else if (options.length) options[options.length - 1].push(line)
    else intro.push(line)
  }
  return {
    intro: intro.join('\n').trim(),
    options: options.map((lines) => lines.join('\n').trim()).filter(Boolean),
  }
}

/** A button as the screen shows it: its icon and label, or its id when the pack
 *  no longer has it. */
export function buttonTitle(button: string, quickButton: QuickButton | undefined): string {
  return quickButton ? `${quickButton.icon} ${quickButton.label}`.trim() : button
}

/** The chat turn that stands for a tap when its card is expanded: "NPC: a dwarf". */
export function requestText(
  card: { button: string; input: string },
  quickButton: QuickButton | undefined,
): string {
  const label = quickButton?.label ?? card.button
  return card.input ? `${label}: ${card.input}` : label
}
