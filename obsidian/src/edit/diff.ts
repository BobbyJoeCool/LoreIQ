// A line diff between a note and the Co-DM's proposal, as changes the DM can tick one by one, and
// the text that results from the ones they keep.

/** A changed run of lines: `old` lines [oldStart, oldEnd) become `new` lines [newStart, newEnd). */
export interface Change {
  oldStart: number
  oldEnd: number
  newStart: number
  newEnd: number
}

export interface Diff {
  /** The original's lines, each with its line break (the last may have none). */
  old: string[]
  /** The proposal's lines, likewise. */
  new: string[]
  changes: Change[]
}

/** Above this many cells, the LCS table is too big: the whole middle becomes one change. */
const MAX_CELLS = 4_000_000

/** Lines with their breaks kept, so joining them gives the text back exactly. */
export function splitLines(text: string): string[] {
  if (text === '') return []
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

/** The changes that turn `before` into `after`, line by line, in order. */
export function diffLines(before: string, after: string): Diff {
  const a = splitLines(before)
  const b = splitLines(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const changes: Change[] = []
  const n = endA - start
  const m = endB - start
  if (n === 0 && m === 0) return { old: a, new: b, changes }
  if (n === 0 || m === 0 || n * m > MAX_CELLS) {
    changes.push({ oldStart: start, oldEnd: endA, newStart: start, newEnd: endB })
    return { old: a, new: b, changes }
  }

  // Longest common subsequence of the middle, from the end, so the walk below goes forward.
  const width = m + 1
  const table = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] =
        a[start + i] === b[start + j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }
  let i = 0
  let j = 0
  let open: Change | null = null
  const close = () => {
    if (open) changes.push(open)
    open = null
  }
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      close()
      i++
      j++
      continue
    }
    open ??= { oldStart: start + i, oldEnd: start + i, newStart: start + j, newEnd: start + j }
    if (j < m && (i === n || table[i * width + j + 1] >= table[(i + 1) * width + j])) {
      j++
      open.newEnd = start + j
    } else {
      i++
      open.oldEnd = start + i
    }
  }
  close()
  return { old: a, new: b, changes }
}

/** The text with the kept changes made and the others left as they were. */
export function applyChanges(diff: Diff, keep: boolean[]): string {
  const out: string[] = []
  let at = 0
  diff.changes.forEach((change, index) => {
    out.push(...diff.old.slice(at, change.oldStart))
    out.push(...(keep[index] ? diff.new.slice(change.newStart, change.newEnd) : diff.old.slice(change.oldStart, change.oldEnd)))
    at = change.oldEnd
  })
  out.push(...diff.old.slice(at))
  return out.join('')
}

/** The text inside a code fence that wraps all of `text`, or null when it isn't one. */
function unfenced(text: string): string | null {
  return text.match(/^\s*```[\w-]*\n([\s\S]*?)\n?```\s*$/)?.[1] ?? null
}

/**
 * The model's reply as text to compare: a code fence around the whole of it taken off, and the
 * whitespace at its start and end made the original's, so a selection's boundary spaces and the
 * final line break are kept and never show up as changes.
 */
export function cleanProposal(original: string, proposal: string): string {
  let text = proposal
  // Unwrap only a fence the model added: not one the original itself is (a selected Mermaid
  // block, say), unless the reply wraps that again.
  const inner = unfenced(text)
  if (inner !== null && (unfenced(original) === null || unfenced(inner) !== null)) text = inner
  const head = original.match(/^\s*/)?.[0] ?? ''
  const tail = original.slice(head.length).match(/\s*$/)?.[0] ?? ''
  const body = text.trim()
  // An empty reply is a model that wrote nothing, not a proposal to delete the text.
  return body ? head + body + tail : original
}
