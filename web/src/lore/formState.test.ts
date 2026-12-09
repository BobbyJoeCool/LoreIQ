// Unit tests for the lore form's state: new forms, changing type, fields and chips.
import { describe, expect, it } from 'vitest'
import type { LoreEntry, LoreType } from '../api/client'
import {
  addLabel,
  changeType,
  checkFields,
  formFromEntry,
  newForm,
  row,
  sameContent,
  toRequest,
} from './formState'

const types: LoreType[] = [
  { type: 'npc', label: 'NPC', suggested_fields: ['Race', 'Age'] },
  { type: 'location', label: 'Location', suggested_fields: ['Region', 'Race'] },
  { type: 'quest', label: 'Plot or quest', suggested_fields: [] },
]

const keys = (form: { fields: { key: string; value: string }[] }) =>
  form.fields.map((item) => [item.key, item.value])

describe('newForm', () => {
  it("starts with the type's suggested fields as empty rows", () => {
    expect(keys(newForm(types, 'npc'))).toEqual([
      ['Race', ''],
      ['Age', ''],
    ])
    expect(newForm(types, 'quest').fields).toEqual([])
  })
})

describe('changeType', () => {
  it("swaps untouched suggestions for the new type's", () => {
    const form = changeType(types, newForm(types, 'npc'), 'location')

    expect(form.type).toBe('location')
    expect(keys(form)).toEqual([
      ['Region', ''],
      ['Race', ''],
    ])
  })

  it('keeps every field with a value, and does not suggest a key already there', () => {
    const start = newForm(types, 'npc')
    start.fields[0].value = 'Dwarf'
    start.fields.push(row('Voice', 'Gravelly'))

    expect(keys(changeType(types, start, 'location'))).toEqual([
      ['Race', 'Dwarf'],
      ['Voice', 'Gravelly'],
      ['Region', ''],
    ])
  })

  it('keeps empty rows the DM added that were not suggestions', () => {
    const start = { ...newForm(types, 'npc'), fields: [row('Nickname', '')] }

    expect(keys(changeType(types, start, 'quest'))).toEqual([['Nickname', '']])
  })
})

describe('addLabel', () => {
  it('adds a trimmed label', () => {
    expect(addLabel(['Bo'], '  Smith ', 20)).toEqual(['Bo', 'Smith'])
  })

  it.each([
    ['blank', '   '],
    ['repeat ignoring case', 'bo'],
  ])('ignores a %s', (_, text) => {
    expect(addLabel(['Bo'], text, 20)).toEqual(['Bo'])
  })

  it('stops at the limit', () => {
    expect(addLabel(['a', 'b'], 'c', 2)).toEqual(['a', 'b'])
  })

  it('cuts a label at 100 characters', () => {
    expect(addLabel([], 'x'.repeat(150), 20)[0]).toHaveLength(100)
  })
})

describe('checkFields', () => {
  it('drops rows without a value', () => {
    const { kept, errors } = checkFields([row('Race', 'Dwarf'), row('Age', '  '), row('', '')])

    expect(keys({ fields: kept })).toEqual([['Race', 'Dwarf']])
    expect(errors).toEqual({})
  })

  it('asks for a name on a row with a value but no key', () => {
    const nameless = row('  ', 'Gravelly')

    expect(checkFields([nameless]).errors).toEqual({
      [nameless.id]: 'Give this field a name, or clear its value.',
    })
  })

  it('flags a second field with the same name, ignoring case', () => {
    const second = row(' race ', 'Elf')

    expect(checkFields([row('Race', 'Dwarf'), second]).errors).toEqual({
      [second.id]: 'Another field is already called "race".',
    })
  })
})

describe('toRequest', () => {
  it('trims the name and fields and keeps field order', () => {
    const form = { ...newForm(types, 'npc'), name: ' Borin ', dmOnly: true, aliases: ['Bo'] }
    const kept = [row(' Voice ', ' Gravelly '), row('Race', 'Dwarf')]

    expect(toRequest(form, kept)).toEqual({
      type: 'npc',
      name: 'Borin',
      body: '',
      aliases: ['Bo'],
      tags: [],
      fields: [
        { key: 'Voice', value: 'Gravelly' },
        { key: 'Race', value: 'Dwarf' },
      ],
      dm_only: true,
    })
  })
})

describe('sameContent', () => {
  const entry: LoreEntry = {
    id: 1,
    campaign_id: 1,
    type: 'npc',
    name: 'Borin',
    body: 'A smith.',
    aliases: ['Bo'],
    tags: ['dwarf'],
    fields: [{ key: 'Race', value: 'Dwarf' }],
    dm_only: false,
    source: 'manual',
    vault_file: null,
    file_modified_at: null,
    also_in_vault: false,
    link_aliases: [],
    links: [],
    backlinks: [],
    created_at: 't',
    updated_at: 't',
  }

  it('ignores row ids and blank rows', () => {
    const a = formFromEntry(entry)
    const b = { ...formFromEntry(entry), fields: [...formFromEntry(entry).fields, row()] }

    expect(sameContent(a, b)).toBe(true)
  })

  it('notices a change', () => {
    expect(sameContent(formFromEntry(entry), { ...formFromEntry(entry), name: 'Borin II' })).toBe(
      false,
    )
  })
})
