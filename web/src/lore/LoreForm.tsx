// The lore entry editor, for a new entry and for editing one.
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useBlocker } from 'react-router'
import {
  ApiUnreachableError,
  hasCode,
  type LoreEntry,
  type LoreEntryCreate,
  type LoreType,
  type LoreTypeName,
} from '../api/client'
import { Dialog } from '../ui/Dialog'
import { MarkdownView } from '../ui/MarkdownView'
import { ChipInput } from './ChipInput'
import { FieldRows } from './FieldRows'
import styles from './LoreEditor.module.css'
import {
  addLabel,
  changeType,
  checkFields,
  LIMITS,
  sameContent,
  suggestionsFor,
  toRequest,
  type FieldErrors,
  type LoreFormState,
} from './formState'

type Props = {
  initial: LoreFormState
  types: LoreType[]
  tagSuggestions: string[]
  submitLabel: string
  save: (body: LoreEntryCreate) => Promise<LoreEntry>
  onSaved: (entry: LoreEntry) => void
  onCancel: () => void
}

/**
 * The form for an entry: name, type, aliases, tags, fields, body (with a preview) and DM only.
 * Warns before leaving with unsaved changes, and shows the server's errors beside their fields.
 */
export function LoreForm({ initial: given, types, tagSuggestions, submitLabel, save, onSaved, onCancel }: Props) {
  const [initial] = useState(given)
  const [form, setForm] = useState(given)
  const [aliasText, setAliasText] = useState('')
  const [tagText, setTagText] = useState('')
  const [preview, setPreview] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const saved = useRef(false)
  const ids = { name: useId(), type: useId(), body: useId(), dm: useId() }

  const dirty = !sameContent(form, initial) || Boolean(aliasText.trim() || tagText.trim())

  // Leaving with unsaved changes asks first: in the app (links, Back) and when
  // closing or reloading the tab. A long write-up lost to a mis-tap is the worst case.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && !saved.current && currentLocation.pathname !== nextLocation.pathname,
  )
  useEffect(() => {
    if (!dirty) return
    /** Ask the browser to confirm leaving the page. */
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  /** Change some of the form's values. */
  const set = (change: Partial<LoreFormState>) => setForm((current) => ({ ...current, ...change }))

  /**
   * Check the fields, count typed but unadded aliases and tags, and save. A failure keeps the form
   * as it was and says what went wrong.
   */
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!form.name.trim() || saving) return
    const { kept, errors } = checkFields(form.fields)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    // Text typed into Aliases or Tags without pressing Enter still counts.
    const complete = {
      ...form,
      aliases: addLabel(form.aliases, aliasText, LIMITS.aliases),
      tags: addLabel(form.tags, tagText, LIMITS.tags),
    }
    setSaving(true)
    setFormError(null)
    try {
      const entry = await save(toRequest(complete, kept))
      saved.current = true
      onSaved(entry)
    } catch (error) {
      setSaving(false)
      if (error instanceof ApiUnreachableError) {
        setFormError("Can't reach the LoreIQ server. Make sure it's running, then try again.")
      } else if (hasCode(error, 'lore_entry_not_found') || hasCode(error, 'campaign_not_found')) {
        setFormError('This entry was deleted, so it can\'t be saved. Copy anything you need first.')
      } else {
        setFormError(`Couldn't save the entry: ${(error as Error).message}`)
      }
    }
  }

  return (
    <form className={styles.form} onSubmit={(event) => void submit(event)} noValidate>
      {/* Locked while saving: the request carries the form as it was at Save, and
          success navigates away, so anything typed meanwhile would be lost. */}
      <fieldset className={styles.lock} disabled={saving}>
        <div className={styles.field}>
          <label htmlFor={ids.name}>Name</label>
          <input
            id={ids.name}
            value={form.name}
            maxLength={LIMITS.name}
            required
            autoComplete="off"
            onChange={(event) => set({ name: event.target.value })}
          />
        </div>

        <div className={styles.inline}>
          <div className={styles.field}>
            <label htmlFor={ids.type}>Type</label>
            <select
              id={ids.type}
              value={form.type}
              onChange={(event) =>
                setForm((current) => changeType(types, current, event.target.value as LoreTypeName))
              }
            >
              {types.map((item) => (
                <option key={item.type} value={item.type}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
          <label className={styles.checkbox} htmlFor={ids.dm}>
            <input
              id={ids.dm}
              type="checkbox"
              checked={form.dmOnly}
              onChange={(event) => set({ dmOnly: event.target.checked })}
            />
            DM only
          </label>
        </div>

        <ChipInput
          label="Aliases"
          noun="alias"
          values={form.aliases}
          onChange={(aliases) => set({ aliases })}
          pending={aliasText}
          onPendingChange={setAliasText}
          limit={LIMITS.aliases}
          hint="Other names it goes by. Type one and press Enter."
        />
        <ChipInput
          label="Tags"
          noun="tag"
          values={form.tags}
          onChange={(tags) => set({ tags })}
          pending={tagText}
          onPendingChange={setTagText}
          limit={LIMITS.tags}
          suggestions={tagSuggestions}
          hint="Type a tag and press Enter. Tags you've used before are suggested."
        />

        <FieldRows
          rows={form.fields}
          onChange={(fields) => {
            set({ fields })
            setFieldErrors({})
          }}
          suggestions={suggestionsFor(types, form.type)}
          errors={fieldErrors}
        />

        <div className={styles.field}>
          <div className={styles.bodyTop}>
            <label htmlFor={ids.body}>Notes</label>
            <div className={styles.toggle} role="group" aria-label="Notes view">
              <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>
                Write
              </button>
              <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>
                Preview
              </button>
            </div>
          </div>
          {preview ? (
            <div className={styles.preview} aria-label="Notes preview" role="region">
              {form.body.trim() ? (
                <MarkdownView text={form.body} />
              ) : (
                <p className={styles.hint}>Nothing to preview yet.</p>
              )}
            </div>
          ) : (
            <textarea
              id={ids.body}
              className={styles.body}
              value={form.body}
              rows={12}
              maxLength={LIMITS.body}
              onChange={(event) => set({ body: event.target.value })}
            />
          )}
          <p className={styles.hint}>Markdown works: **bold**, *italics*, lists, headings.</p>
        </div>

        {formError && (
          <p className={styles.error} role="alert">
            {formError}
          </p>
        )}
        <div className={styles.actions}>
          <button type="button" className={styles.secondary} onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" disabled={!form.name.trim() || saving}>
            {saving ? 'Saving…' : submitLabel}
          </button>
        </div>
      </fieldset>

      {blocker.state === 'blocked' && (
        <Dialog title="Discard your changes?" onClose={() => blocker.reset()}>
          <p>Your changes to this entry haven't been saved.</p>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={() => blocker.reset()}>
              Keep editing
            </button>
            <button type="button" data-danger onClick={() => blocker.proceed()}>
              Discard changes
            </button>
          </div>
        </Dialog>
      )}
    </form>
  )
}
