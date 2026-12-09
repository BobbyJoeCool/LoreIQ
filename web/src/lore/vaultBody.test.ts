// Unit tests for readableVaultBody: callouts and wikilinks in a vault note.
import { describe, expect, it } from 'vitest'
import { readableVaultBody } from './vaultBody'

describe('readableVaultBody', () => {
  it('drops the infobox, whose facts are the fields table', () => {
    const body = '\n> [!infobox|right wikipedia]+\n> # Borin\n> **Race:** Dwarf\n\n### Who He Is\n\nA smith.'
    expect(readableVaultBody(body)).toBe('### Who He Is\n\nA smith.')
  })

  it('keeps other callouts, with their title in bold', () => {
    expect(readableVaultBody('> [!NOTE] Rules\n> Roll twice.')).toBe('> **Rules**\n> Roll twice.')
    expect(readableVaultBody('>[!tip]\n> Be kind.')).toBe('>\n> Be kind.')
  })

  it('keeps a plain quote right after an infobox ends', () => {
    expect(readableVaultBody('> [!infobox]\n> x\n\n> A quote.')).toBe('> A quote.')
  })

  it('shows wikilinks as their text and leaves embeds out', () => {
    expect(
      readableVaultBody('See [[Brinemoor]], [[The Saltwick Guild|the Guild]] and [[Sela#Rites]]. ![[map.png]]'),
    ).toBe('See Brinemoor, the Guild and Sela › Rites. ')
  })

  it('reads an escaped pipe in a table link', () => {
    expect(readableVaultBody('| [[Borin Ironhand\\|Borin]] | smith |')).toBe('| Borin | smith |')
  })

  it('links a wikilink to the entry it resolves to, and leaves the rest as text', () => {
    const linkTo = (target: string) => (target === 'Brinemoor' ? '/campaigns/1/lore/4' : null)
    expect(
      readableVaultBody('See [[Brinemoor#The Docks|the [old docks]] and [[The Drowned Bell]].', linkTo),
    ).toBe('See [the \\[old docks](</campaigns/1/lore/4>) and The Drowned Bell.')
  })

  it('links by the target, whatever text the link shows', () => {
    const linkTo = (target: string) => (target === 'Borin Ironhand' ? '/campaigns/1/lore/7' : null)
    expect(readableVaultBody('[[Borin Ironhand|the smith]] and [[Borin Ironhand]]', linkTo)).toBe(
      '[the smith](</campaigns/1/lore/7>) and [Borin Ironhand](</campaigns/1/lore/7>)',
    )
  })

  it('links an escaped table link by its name, without the backslash', () => {
    const linkTo = (target: string) => (target === 'Borin Ironhand' ? '/campaigns/1/lore/7' : null)
    expect(readableVaultBody('| [[Borin Ironhand\\|Borin]] | smith |', linkTo)).toBe(
      '| [Borin](</campaigns/1/lore/7>) | smith |',
    )
  })
})
