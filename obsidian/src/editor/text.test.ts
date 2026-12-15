import { describe, expect, it } from 'vitest'
import { blockGap, CONTINUE_CHARS, joinGap, quickInput, quoteSelection, textBefore } from './text'

describe('textBefore', () => {
  it('sends short text whole', () => {
    expect(textBefore('Every dawn he')).toBe('Every dawn he')
  })

  it('keeps at most 2,000 characters, starting at a line break', () => {
    const before = `${'old line\n'.repeat(300)}The harbour at dawn.`
    const sent = textBefore(before)

    expect(sent.length).toBeLessThanOrEqual(CONTINUE_CHARS)
    expect(sent.startsWith('old line')).toBe(true)
    expect(sent.endsWith('The harbour at dawn.')).toBe(true)
  })

  it('starts at a space when the window has no line break', () => {
    const sent = textBefore('word '.repeat(10), 12)

    expect(sent).toBe('word word ')
  })

  it('cuts mid-word only when the window has no break at all', () => {
    expect(textBefore('abcdefghij', 4)).toBe('ghij')
  })
})

describe('quickInput', () => {
  it('collapses a selection to one line', () => {
    expect(quickInput('  the smith\nof   Brinemoor ')).toBe('the smith of Brinemoor')
  })

  it('cuts a long selection at a word, within the limit', () => {
    const input = quickInput('harbour '.repeat(40))

    expect(input.length).toBeLessThanOrEqual(200)
    expect(input.endsWith('harbour')).toBe(true)
  })

  it('is empty with no selection', () => {
    expect(quickInput('')).toBe('')
  })
})

describe('quoteSelection', () => {
  it('quotes each line and leaves a blank line for the question', () => {
    expect(quoteSelection('Borin forges.\n\nHe owes the guild.\n')).toBe(
      '> Borin forges.\n>\n> He owes the guild.\n\n',
    )
  })
})

describe('blockGap', () => {
  it.each([
    ['', ''],
    ['Notes\n\n', ''],
    ['Notes\n', '\n'],
    ['Notes', '\n\n'],
  ])('puts a reply after %j on its own line', (before, gap) => {
    expect(blockGap(before)).toBe(gap)
  })
})

describe('joinGap', () => {
  it.each([
    ['Every dawn he', 'walks', ' '],
    ['Every dawn he ', 'walks', ''],
    ['Every dawn he', ' walks', ''],
    ['Every dawn he', ', at last,', ''],
    ['Every dawn he', '.', ''],
    ['', 'Borin', ''],
  ])('joins %j and %j with %j', (before, first, gap) => {
    expect(joinGap(before, first)).toBe(gap)
  })
})
