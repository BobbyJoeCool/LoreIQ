// A vault note's body made readable on the entry page. The stored body is the
// note as written in Obsidian; plain Markdown doesn't know Obsidian's callouts or
// wikilinks, so they'd show as raw syntax.

/** Callout types whose lines the importer reads as fields (the CoDM pack's
 *  `infobox_callouts`). The fields table already shows them. */
const INFOBOX_CALLOUTS = ['infobox']

const CALLOUT = /^(\s*>\s*)\[!([\w-]+)(?:\|[^\]]*)?\][+-]?\s*(.*)$/
const WIKILINK = /(!?)\[\[([^\]|#]*)(?:#([^\]|]*))?(?:\\?\|([^\]]*))?\]\]/g

/** Drop infobox callouts, turn other callout headers into a bold title, and show
 *  wikilinks as their text (embeds, such as images, are left out). */
export function readableVaultBody(body: string): string {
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
    .replace(WIKILINK, (_, embed: string, target: string, heading: string, shown: string) =>
      embed ? '' : shown || (heading ? `${target} › ${heading}` : target) || heading || '',
    )
    .replace(/^\n+/, '')
}
