// What the editor commands take from a note and how their replies join it: the text before the
// cursor for Continue here, a selection as a quick button's context or quoted in the chat, and the
// gap a reply needs before it.

/** How much text before the cursor Continue here sends (Bob, #112). */
export const CONTINUE_CHARS = 2000
/** A quick button's context is one line, up to the server's limit. */
export const QUICK_INPUT_CHARS = 200

/**
 * The last `max` characters before the cursor, starting at a line break when there's one in the
 * window (so it doesn't open mid-sentence), else at a space. Whole when it's short enough.
 */
export function textBefore(before: string, max = CONTINUE_CHARS): string {
  if (before.length <= max) return before
  const window = before.slice(before.length - max)
  const line = window.indexOf('\n')
  if (line !== -1 && line < window.length - 1) return window.slice(line + 1)
  const space = window.indexOf(' ')
  if (space !== -1 && space < window.length - 1) return window.slice(space + 1)
  return window
}

/** A selection as a quick button's one-line context: spaces collapsed, cut at a word. */
export function quickInput(selection: string, max = QUICK_INPUT_CHARS): string {
  const line = selection.replace(/\s+/g, ' ').trim()
  if (line.length <= max) return line
  const cut = line.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return (space > max / 2 ? cut.slice(0, space) : cut).trim()
}

/** A selection quoted for the chat's message box, with a blank line after for the question. */
export function quoteSelection(selection: string): string {
  const lines = selection.replace(/\s+$/, '').split('\n')
  return `${lines.map((line) => (line ? `> ${line}` : '>')).join('\n')}\n\n`
}

/** What goes before a block (a quick button's reply) so it starts on a line of its own. */
export function blockGap(before: string): string {
  if (before === '' || before.endsWith('\n\n')) return ''
  return before.endsWith('\n') ? '\n' : '\n\n'
}

/**
 * What goes before a continuation's first piece: a space when the note stops at the end of a word
 * and the piece starts with one, so "Every dawn he" + "walks" reads "he walks".
 */
export function joinGap(before: string, first: string): string {
  if (before === '' || /\s$/.test(before) || /^\s/.test(first)) return ''
  if (/^[.,;:!?)\]}'"’”…-]/.test(first)) return ''
  return ' '
}
