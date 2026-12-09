// A vault note's body made readable on the entry page. The stored body is the
// note as written in Obsidian; plain Markdown doesn't know Obsidian's callouts or
// wikilinks, so they'd show as raw syntax. A wikilink to a note LoreIQ knows
// becomes a link to its entry.

/** Callout types whose lines the importer reads as fields (the CoDM pack's
 *  `infobox_callouts`). The fields table already shows them. */
const INFOBOX_CALLOUTS = ['infobox']

const CALLOUT = /^(\s*>\s*)\[!([\w-]+)(?:\|[^\]]*)?\][+-]?\s*(.*)$/
// The same shape as the importer's (vault.py): the target stops before an escaped
// pipe (`[[Note\\|shown]]` in a table), so its backslash isn't part of the name.
const WIKILINK = /(!?)\[\[([^\]|#]*?)(?:#([^\]|]*?))?(?:\\?\|([^\]]*))?\]\]/g

/** Where a wikilink's target leads: an app path, or null when it's unresolved. */
export type LinkTo = (target: string) => string | null

/** Escape the characters that would end or break a Markdown link's text. */
const escapeLinkText = (text: string) => text.replace(/[[\]\\]/g, (char) => `\\${char}`)

/** Drop infobox callouts, turn other callout headers into a bold title, and show
 *  wikilinks as their text, linked when `linkTo` knows the note (embeds, such as
 *  images, are left out). */
export function readableVaultBody(body: string, linkTo: LinkTo = () => null): string {
  const kept: string[] = []
  let skipping = false
  for (const line of body.split('\n')) {
    const callout = line.match(CALLOUT)
    if (callout) {
      skipping = INFOBOX_CALLOUTS.includes(callout[2].toLowerCase())
      if (!skipping) kept.push(callout[3] ? `${callout[1]}**${callout[3]}**` : callout[1].trimEnd())
      continue
    }
    if (skipping && line.trimStart().startsWith('>')) continue
    skipping = false
    kept.push(line)
  }
  return kept
    .join('\n')
    .replace(WIKILINK, (_, embed: string, target: string, heading: string, shown: string) => {
      if (embed) return ''
      const text = shown || (heading ? `${target} › ${heading}` : target) || heading || ''
      const href = target ? linkTo(target.trim()) : null
      return href ? `[${escapeLinkText(text)}](<${href}>)` : text
    })
    .replace(/^\n+/, '')
}
