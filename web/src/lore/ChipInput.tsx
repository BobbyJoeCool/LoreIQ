// A list of short labels (aliases, tags): type one and press Enter to add it.
import { useId, type KeyboardEvent } from 'react'
import { addLabel, LIMITS } from './formState'
import styles from './LoreEditor.module.css'

type Props = {
  label: string
  /** "alias" or "tag", for the remove buttons' names. */
  noun: string
  values: string[]
  onChange: (values: string[]) => void
  /** Text typed but not yet added; the editor adds it on save too. */
  pending: string
  onPendingChange: (text: string) => void
  limit: number
  suggestions?: string[]
  hint?: string
}

/**
 * A list of chips (aliases or tags) with a box to type the next one, a remove button on each, and
 * suggestions. Says when the list is full.
 */
export function ChipInput(props: Props) {
  const { label, noun, values, onChange, pending, onPendingChange, limit, suggestions, hint } = props
  const inputId = useId()
  const listId = useId()
  const hintId = useId()
  const full = values.length >= limit

  /** Enter adds what's typed as a chip instead of submitting the form. */
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return
    event.preventDefault() // Enter adds a chip; it doesn't submit the form.
    onChange(addLabel(values, pending, limit))
    onPendingChange('')
  }

  return (
    <div className={styles.field}>
      <label htmlFor={inputId}>{label}</label>
      {values.length > 0 && (
        <ul className={styles.chips} aria-label={label}>
          {values.map((value) => (
            <li key={value} className={styles.chip}>
              {value}
              <button
                type="button"
                className={styles.chipRemove}
                aria-label={`Remove ${noun} ${value}`}
                onClick={() => onChange(values.filter((item) => item !== value))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        id={inputId}
        value={pending}
        maxLength={LIMITS.label}
        disabled={full}
        list={suggestions ? listId : undefined}
        aria-describedby={hintId}
        autoComplete="off"
        onChange={(event) => onPendingChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {suggestions && (
        <datalist id={listId}>
          {suggestions
            .filter((item) => !values.some((value) => value.toLowerCase() === item.toLowerCase()))
            .map((item) => (
              <option key={item} value={item} />
            ))}
        </datalist>
      )}
      <p id={hintId} className={styles.hint}>
        {full ? `That's the most an entry can have (${limit}).` : hint}
      </p>
    </div>
  )
}
