// The lore editor's form, as plain data and pure functions: what a new entry
// starts with, what changing the type does, and turning the form into a request.
import type { LoreEntry, LoreEntryCreate, LoreType, LoreTypeName } from '../api/client'

// The API's limits (decision D39).
export const LIMITS = {
  name: 200,
  body: 50_000,
  label: 100,
  aliases: 20,
  tags: 30,
  fields: 50,
  fieldKey: 50,
  fieldValue: 500,
}

export type FieldRow = { id: number; key: string; value: string }

export type LoreFormState = {
  type: LoreTypeName
  name: string
  body: string
  aliases: string[]
  tags: string[]
  fields: FieldRow[]
  dmOnly: boolean
}

let lastRowId = 0
/** Rows need stable ids for React keys and focus, since keys can repeat or be blank. */
export const row = (key = '', value = ''): FieldRow => ({ id: ++lastRowId, key, value })

/** The fields a lore type suggests, such as an NPC's role and location. */
export function suggestionsFor(types: LoreType[], type: LoreTypeName): string[] {
  return types.find((item) => item.type === type)?.suggested_fields ?? []
}

/** A new entry: the type's suggested fields as empty rows, ready to fill in. */
export function newForm(types: LoreType[], type: LoreTypeName = 'npc'): LoreFormState {
  return {
    type,
    name: '',
    body: '',
    aliases: [],
    tags: [],
    fields: suggestionsFor(types, type).map((key) => row(key)),
    dmOnly: false,
  }
}

/** The form's state for editing a saved entry. */
export function formFromEntry(entry: LoreEntry): LoreFormState {
  return {
    type: entry.type,
    name: entry.name,
    body: entry.body,
    aliases: [...entry.aliases],
    tags: [...entry.tags],
    fields: entry.fields.map((item) => row(item.key, item.value)),
    dmOnly: entry.dm_only,
  }
}

/**
 * Changing the type keeps every field with a value. Untouched suggestion rows
 * (the old type's, still empty) give way to the new type's suggestions.
 */
export function changeType(types: LoreType[], form: LoreFormState, type: LoreTypeName) {
  const oldSuggestions = new Set(suggestionsFor(types, form.type).map(fold))
  const kept = form.fields.filter(
    (item) => item.value.trim() || !oldSuggestions.has(fold(item.key)) || !item.key.trim(),
  )
  const used = new Set(kept.map((item) => fold(item.key)))
  const added = suggestionsFor(types, type)
    .filter((key) => !used.has(fold(key)))
    .map((key) => row(key))
  return { ...form, type, fields: [...kept, ...added] }
}

/** A field name as compared: trimmed, ignoring case. */
const fold = (text: string) => text.trim().toLocaleLowerCase()

/** Add a chip (alias or tag) unless it's blank, a repeat (ignoring case) or one too many. */
export function addLabel(labels: string[], text: string, limit: number): string[] {
  const label = text.trim().slice(0, LIMITS.label)
  if (!label || labels.length >= limit) return labels
  if (labels.some((existing) => fold(existing) === fold(label))) return labels
  return [...labels, label]
}

export type FieldErrors = Record<number, string>

/** Rows with no value are dropped; what's left needs a name, and no two the same. */
export function checkFields(fields: FieldRow[]): { kept: FieldRow[]; errors: FieldErrors } {
  const kept = fields.filter((item) => item.value.trim())
  const errors: FieldErrors = {}
  const seen = new Set<string>()
  for (const item of kept) {
    const key = fold(item.key)
    if (!key) errors[item.id] = 'Give this field a name, or clear its value.'
    else if (seen.has(key)) errors[item.id] = `Another field is already called "${item.key.trim()}".`
    seen.add(key)
  }
  return { kept, errors }
}

/** The request body for a valid form. Pending chip text is the caller's to add first. */
export function toRequest(form: LoreFormState, kept: FieldRow[]): LoreEntryCreate {
  return {
    type: form.type,
    name: form.name.trim(),
    body: form.body,
    aliases: form.aliases,
    tags: form.tags,
    fields: kept.map((item) => ({ key: item.key.trim(), value: item.value.trim() })),
    dm_only: form.dmOnly,
  }
}

/** Has anything the DM would lose changed? Row ids and blank rows don't count. */
export function sameContent(a: LoreFormState, b: LoreFormState): boolean {
  /** The form as text to compare, without row ids or blank rows. */
  const comparable = (form: LoreFormState) =>
    JSON.stringify({
      ...form,
      fields: form.fields
        .filter((item) => item.key.trim() || item.value.trim())
        .map((item) => [item.key, item.value]),
    })
  return comparable(a) === comparable(b)
}
