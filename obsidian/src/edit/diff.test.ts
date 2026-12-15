import { describe, expect, it } from 'vitest'
import { applyChanges, cleanProposal, diffLines, splitLines } from './diff'

const NOTE = '---\nrace: dwarf\n---\n# Borin\n\nThe smith.\n\n## Rumors\n\n- He owes the guild.\n'

describe('splitLines', () => {
  it('keeps each line break, so joining gives the text back', () => {
    expect(splitLines('a\nb\n')).toEqual(['a\n', 'b\n'])
    expect(splitLines('a\nb')).toEqual(['a\n', 'b'])
    expect(splitLines('')).toEqual([])
    expect(splitLines('\n\n')).toEqual(['\n', '\n'])
  })
})

describe('diffLines', () => {
  it('finds no changes in the same text', () => {
    expect(diffLines(NOTE, NOTE).changes).toEqual([])
  })

  it('finds an added line', () => {
    const after = NOTE.replace('- He owes the guild.\n', '- He owes the guild.\n- The mayor wants him gone.\n')
    const { changes, new: lines } = diffLines(NOTE, after)

    expect(changes).toHaveLength(1)
    expect(lines.slice(changes[0].newStart, changes[0].newEnd)).toEqual(['- The mayor wants him gone.\n'])
    expect(changes[0].oldStart).toBe(changes[0].oldEnd)
  })

  it('finds separate changes in frontmatter and body', () => {
    const after = NOTE.replace('race: dwarf', 'race: duergar').replace('The smith.', 'The smith of Brinemoor.')

    const { changes } = diffLines(NOTE, after)

    expect(changes).toHaveLength(2)
    expect(changes.map((c) => [c.oldStart, c.oldEnd])).toEqual([
      [1, 2],
      [5, 6],
    ])
  })

  it('finds a removed line', () => {
    const after = NOTE.replace('\n## Rumors\n\n- He owes the guild.\n', '')
    const diff = diffLines(NOTE, after)

    expect(applyChanges(diff, diff.changes.map(() => true))).toBe(after)
  })

  it('makes everything one change when a side is empty', () => {
    expect(diffLines('', 'new\n').changes).toEqual([{ oldStart: 0, oldEnd: 0, newStart: 0, newEnd: 1 }])
  })
})

describe('applyChanges', () => {
  const after = NOTE.replace('race: dwarf', 'race: duergar').replace('The smith.', 'The smith of Brinemoor.')
  const diff = diffLines(NOTE, after)

  it('gives the proposal when every change is kept', () => {
    expect(applyChanges(diff, [true, true])).toBe(after)
  })

  it('gives the original when none is kept', () => {
    expect(applyChanges(diff, [false, false])).toBe(NOTE)
  })

  it('makes only the kept changes', () => {
    expect(applyChanges(diff, [false, true])).toBe(NOTE.replace('The smith.', 'The smith of Brinemoor.'))
  })
})

describe('cleanProposal', () => {
  it('takes off a code fence around the whole reply', () => {
    expect(cleanProposal('# A\n', '```markdown\n# A\nmore\n```')).toBe('# A\nmore\n')
  })

  it("matches the original's final line break", () => {
    expect(cleanProposal('# A\n', '# A\nmore')).toBe('# A\nmore\n')
    expect(cleanProposal('# A', '# A\nmore\n\n')).toBe('# A\nmore')
  })

  it('drops blank lines before the text', () => {
    expect(cleanProposal('x\n', '\n\nx\ny\n')).toBe('x\ny\n')
  })

  it("keeps a selection's boundary spaces, whether or not the model kept them", () => {
    expect(cleanProposal('The smith ', 'The mayor ')).toBe('The mayor ')
    expect(cleanProposal('The smith ', 'The mayor')).toBe('The mayor ')
    expect(cleanProposal(' smith', 'mayor')).toBe(' mayor')
  })

  it('finds no change in an unchanged reply with different edge whitespace', () => {
    expect(cleanProposal('The smith ', 'The smith')).toBe('The smith ')
    expect(cleanProposal('  - item\n', '- item\n\n')).toBe('  - item\n')
  })

  it('reads an empty reply as no change, not a deletion', () => {
    expect(cleanProposal('The smith.\n', '  \n')).toBe('The smith.\n')
  })

  it('keeps the fences of a selected fenced block', () => {
    const mermaid = '```mermaid\ngraph TD; A-->B\n```'

    expect(cleanProposal(mermaid, mermaid)).toBe(mermaid)
    expect(cleanProposal(mermaid, '```mermaid\ngraph TD; A-->C\n```')).toBe('```mermaid\ngraph TD; A-->C\n```')
  })

  it('unwraps a fence the model put around a selected fenced block', () => {
    const mermaid = '```mermaid\ngraph TD; A-->B\n```'

    expect(cleanProposal(mermaid, `\`\`\`markdown\n${mermaid}\n\`\`\``)).toBe(mermaid)
  })

  it('leaves a fence inside the text alone', () => {
    const text = 'Intro\n```\ncode\n```\nOutro\n'

    expect(cleanProposal(text, text)).toBe(text)
  })
})
