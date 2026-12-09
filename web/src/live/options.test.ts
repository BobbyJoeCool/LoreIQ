// Unit tests for parseOptions: a reply's intro and numbered options.
import { describe, expect, it } from 'vitest'
import { buttonTitle, parseOptions, requestText } from './options'

describe('parseOptions', () => {
  it.each([
    ['1. Mara\n2. Tobin\n3. Wex'],
    ['1) Mara\n2) Tobin\n3) Wex'],
    ['**1.** Mara\n**2.** Tobin\n**3.** Wex'],
    ['### 1. Mara\n### 2. Tobin\n### 3. Wex'],
    ['Option 1: Mara\nOption 2: Tobin\nOption 3: Wex'],
  ])('splits %j into its three options', (reply) => {
    expect(parseOptions(reply)).toEqual({ intro: '', options: ['Mara', 'Tobin', 'Wex'] })
  })

  it('keeps an option written over several lines together', () => {
    const { options } = parseOptions('1. **Mara**\n\nA fisher.\n2. Tobin\n3. Wex')
    expect(options[0]).toBe('**Mara**\n\nA fisher.')
  })

  it('keeps text before the first option as an intro', () => {
    expect(parseOptions('Here you go:\n\n1. Mara\n2. Tobin').intro).toBe('Here you go:')
  })

  it('finds no options in a reply without numbers', () => {
    expect(parseOptions('Mara, a fisher.')).toEqual({ intro: 'Mara, a fisher.', options: [] })
  })

  it("doesn't count an indented number as an option", () => {
    expect(parseOptions('1. Mara\n   2. her boat\n2. Tobin').options).toHaveLength(2)
  })
})

describe('buttonTitle and requestText', () => {
  const npc = { id: 'npc', label: 'NPC', icon: '🧑' }

  it("shows the pack's icon and label, or the id once the pack lacks the button", () => {
    expect(buttonTitle('npc', npc)).toBe('🧑 NPC')
    expect(buttonTitle('npc', { ...npc, icon: '' })).toBe('NPC')
    expect(buttonTitle('dragon', undefined)).toBe('dragon')
  })

  it('writes a tap as a chat turn, with its context when there is one', () => {
    expect(requestText({ button: 'npc', input: '' }, npc)).toBe('NPC')
    expect(requestText({ button: 'npc', input: 'a dwarf' }, npc)).toBe('NPC: a dwarf')
    expect(requestText({ button: 'dragon', input: '' }, undefined)).toBe('dragon')
  })
})
