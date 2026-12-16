// Fill out a note from its template (#124): which template the note came from, which of its
// headings and fields are still open, and where the template's guide lives. Plain text in, plain
// answers out; main.ts reads the vault.

/** A template in the vault: its name (the file's name) and text. */
export interface TemplateNote {
  name: string
  text: string
}

/** Where the guides live, inside the templates folder (Bob, #124). */
export const GUIDES_FOLDER = 'Guides'

/** The share of a template's headings a note needs to be matched to it, and the fewest. */
const MATCH_SHARE = 0.6
const MATCH_MIN = 2

/** The most open parts sent; the server takes 100. */
export const MAX_OPEN = 100

/** Obsidian's templates folder, from the core Templates plugin's settings (`templates.json`). */
export function templatesFolder(settings: string | null): string {
  try {
    const folder = settings ? (JSON.parse(settings) as { folder?: unknown }).folder : null
    if (typeof folder === 'string' && folder.trim()) return trimSlashes(folder.trim())
  } catch {
    // Unreadable settings: the usual folder.
  }
  return 'Templates'
}

/** The guide note's path for a template. */
export function guidePath(folder: string, template: string): string {
  return `${folder}/${GUIDES_FOLDER}/${template}.md`
}

/** Whether a vault path is a template: in the templates folder, and not a guide. */
export function isTemplatePath(folder: string, path: string): boolean {
  return path.startsWith(`${folder}/`) && !path.startsWith(`${folder}/${GUIDES_FOLDER}/`) && path.endsWith('.md')
}

function trimSlashes(path: string): string {
  return path.replace(/^\/+|\/+$/g, '')
}

/**
 * The template the note names in its frontmatter (`template: Person`), or null. A wikilink, a
 * path or ".md" around the name is dropped: `"[[Templates/Person]]"` is Person.
 */
export function namedTemplate(note: string): string | null {
  const front = frontmatter(note)
  if (front === null) return null
  const match = /^template:[ \t]*(.*)$/m.exec(front)
  if (!match) return null
  let name = match[1].trim().replace(/^["']|["']$/g, '')
  name = name.replace(/^\[\[|\]\]$/g, '').split('|')[0]
  name = name.split('/').pop() ?? ''
  name = name.replace(/\.md$/i, '').trim()
  return name || null
}

/** The note's frontmatter, without its fences, or null if it has none. */
function frontmatter(note: string): string | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(note)
  return match ? match[1] : null
}

/** The template a note names, among those in the vault (by name, ignoring case), or null. */
export function findTemplate(templates: TemplateNote[], name: string): TemplateNote | null {
  const wanted = name.toLowerCase()
  return templates.find((t) => t.name.toLowerCase() === wanted) ?? null
}

/**
 * The template whose headings the note shares most: at least 60% of the template's headings,
 * and two or more. Null when none comes close, or two come equally close.
 */
export function matchByHeadings(note: string, templates: TemplateNote[]): TemplateNote | null {
  const have = new Set(parse(note).headings.map((h) => h.key))
  let best: TemplateNote | null = null
  let bestScore = 0
  let tied = false
  for (const template of templates) {
    const want = new Set(parse(template.text).headings.map((h) => h.key))
    if (want.size === 0) continue
    const shared = [...want].filter((key) => have.has(key)).length
    const score = shared / want.size
    if (shared < MATCH_MIN || score < MATCH_SHARE) continue
    if (score > bestScore) {
      best = template
      bestScore = score
      tied = false
    } else if (score === bestScore) {
      tied = true
    }
  }
  return tied ? null : best
}

/**
 * The note's open parts, as labels for the Co-DM: each heading with nothing under it, or only
 * the template's own placeholder text, and each `**Field:**` with no value, or only the
 * template's. A heading straight above a deeper one is a parent, not open. A label open more than
 * once names the heading it's under, so each can be told apart. At most MAX_OPEN.
 */
export function openParts(note: string, template: string | null): string[] {
  const mine = parse(note)
  const theirs = template === null ? null : parse(template)
  // A template can repeat a heading or field (a Summary under each act): keep every placeholder.
  const placeholders = collect(theirs?.headings.map((h) => [h.key, h.body]) ?? [])
  const fieldValues = collect(theirs?.fields.map((f) => [f.key, f.value]) ?? [])
  const isPlaceholder = (known: Map<string, Set<string>>, key: string, text: string) =>
    text !== '' && (known.get(key)?.has(text) ?? false)
  const open: { line: number; label: string; section: string | null }[] = []

  for (const heading of mine.headings) {
    if (heading.parent || heading.structured) continue
    if (heading.body === '' || isPlaceholder(placeholders, heading.key, heading.body)) {
      const label = `${'#'.repeat(heading.level)} ${heading.title}`
      open.push({ line: heading.line, label, section: heading.section })
    }
  }
  for (const field of mine.fields) {
    if (field.value === '' || isPlaceholder(fieldValues, field.key, field.value)) {
      open.push({ line: field.line, label: `**${field.label}:**`, section: field.section })
    }
  }
  // How often each label is in the note, open or not: a repeated one needs its section.
  const count = new Map<string, number>()
  const labels = [
    ...mine.headings.map((h) => `${'#'.repeat(h.level)} ${h.title}`),
    ...mine.fields.map((f) => `**${f.label}:**`),
  ]
  for (const label of labels) count.set(label, (count.get(label) ?? 0) + 1)
  return open
    .sort((a, b) => a.line - b.line)
    .slice(0, MAX_OPEN)
    .map((part) =>
      (count.get(part.label) ?? 0) > 1 && part.section ? `${part.label} (under ${part.section})` : part.label,
    )
}

/** Each key's texts, for a template that repeats a heading or field. */
function collect(pairs: [string, string][]): Map<string, Set<string>> {
  const known = new Map<string, Set<string>>()
  for (const [key, text] of pairs) {
    const texts = known.get(key) ?? new Set<string>()
    texts.add(text)
    known.set(key, texts)
  }
  return known
}

interface Heading {
  line: number
  level: number
  title: string
  /** The title compared between note and template: lowercase, without emphasis or a colon. */
  key: string
  /** The prose under it until the next heading, without blank lines, rules or quote marks. */
  body: string
  /** Whether fields, embeds or a table are under it: the template's own layout, not open. */
  structured: boolean
  /** Whether a deeper heading comes straight after it. */
  parent: boolean
  /** The title of the heading it's under, if any. */
  section: string | null
}

interface Field {
  line: number
  label: string
  key: string
  value: string
  /** The title of the heading it's under, if any. */
  section: string | null
}

const HEADING = /^(?:>[ \t]?)*(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/
const FIELD = /^(?:>[ \t]?)*(?:[-*+][ \t]+)?\*\*([^*\n]+?)\*\*(.*)$/
const FENCE = /^(?:>[ \t]?)*[ \t]*(```|~~~)/

/** The note's headings and fields, outside its frontmatter and code blocks. */
function parse(text: string): { headings: Heading[]; fields: Field[] } {
  const lines = text.split(/\r?\n/)
  const front = frontmatter(text)
  const start = front === null ? 0 : front.split(/\r?\n/).length + 2
  const headings: Heading[] = []
  const fields: Field[] = []
  let current: { heading: Heading; body: string[] } | null = null
  // The headings above the current line, outermost first, for each part's section.
  const outer: Heading[] = []
  let inFence = false

  const finish = () => {
    if (current) current.heading.body = current.body.join('\n')
  }

  for (let i = start; i < lines.length; i++) {
    const line = lines[i]
    if (FENCE.test(line)) {
      inFence = !inFence
      current?.body.push(line.trim())
      continue
    }
    if (inFence) {
      current?.body.push(line.trim())
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      const level = heading[1].length
      if (current && current.body.length === 0 && level > current.heading.level) current.heading.parent = true
      finish()
      const title = heading[2]
      while (outer.length > 0 && outer[outer.length - 1].level >= level) outer.pop()
      const section = outer.length > 0 ? outer[outer.length - 1].title : null
      const entry: Heading = {
        line: i,
        level,
        title,
        key: keyOf(title),
        body: '',
        structured: false,
        parent: false,
        section,
      }
      headings.push(entry)
      outer.push(entry)
      current = { heading: entry, body: [] }
      continue
    }
    const field = FIELD.exec(line)
    if (field) {
      const { label, value } = splitField(field[1], field[2])
      if (label) {
        fields.push({ line: i, label, key: keyOf(label), value, section: current?.heading.title ?? null })
        if (current) current.heading.structured = true
        continue
      }
    }
    const content = bodyLine(line)
    if (!content) continue
    if (/^!\[\[|^\|/.test(content)) {
      if (current) current.heading.structured = true
    } else {
      current?.body.push(content)
    }
  }
  finish()
  return { headings, fields }
}

/** A field's label and value: `**Race:** Dwarf` and `**Race**: Dwarf` are both Race, Dwarf. */
function splitField(bold: string, rest: string): { label: string; value: string } {
  const inside = bold.trim()
  if (inside.endsWith(':')) return { label: inside.slice(0, -1).trim(), value: rest.trim() }
  if (rest.startsWith(':')) return { label: inside, value: rest.slice(1).trim() }
  // Bold text that isn't a label, such as a bold heading's title or emphasis in a sentence.
  return { label: '', value: '' }
}

/** A body line as compared: without quote marks and spaces; blank lines and rules count as none. */
function bodyLine(line: string): string {
  const text = line.replace(/^(?:>[ \t]?)*/, '').trim()
  if (!text || /^([-*_])(?:[ \t]*\1){2,}$/.test(text)) return ''
  return text
}

function keyOf(title: string): string {
  return title
    .replace(/[*_`]/g, '')
    .replace(/:\s*$/, '')
    .trim()
    .toLowerCase()
}
