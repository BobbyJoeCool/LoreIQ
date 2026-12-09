// The entry's fields, like the vault's infobox: rows of name and value, in order.
import { useId } from 'react'
import { LIMITS, row, type FieldErrors, type FieldRow } from './formState'
import styles from './LoreEditor.module.css'

type Props = {
  rows: FieldRow[]
  onChange: (rows: FieldRow[]) => void
  suggestions: string[]
  errors: FieldErrors
}

/**
 * The entry's fields as rows of name and value, each with move up, move down and remove, plus Add
 * field. Suggests the type's field names not used yet.
 */
export function FieldRows({ rows, onChange, suggestions, errors }: Props) {
  const listId = useId()
  const used = new Set(rows.map((item) => item.key.trim().toLowerCase()))
  const unused = suggestions.filter((key) => !used.has(key.toLowerCase()))

  /** Change one row. */
  const update = (id: number, change: Partial<FieldRow>) =>
    onChange(rows.map((item) => (item.id === id ? { ...item, ...change } : item)))
  /** Swap a row with the one above (-1) or below (+1). */
  const move = (index: number, by: number) => {
    const next = [...rows]
    ;[next[index], next[index + by]] = [next[index + by], next[index]]
    onChange(next)
  }
  /** A row's name for its buttons' labels: its field name, or its position when blank. */
  const name = (item: FieldRow, index: number) => item.key.trim() || `field ${index + 1}`

  return (
    <fieldset className={styles.fieldset}>
      <legend>Fields</legend>
      <p className={styles.hint}>Rows left without a value aren't saved.</p>
      <datalist id={listId}>
        {unused.map((key) => (
          <option key={key} value={key} />
        ))}
      </datalist>
      {rows.length > 0 && (
        <ol className={styles.rows}>
          {rows.map((item, index) => (
            <li key={item.id} className={styles.row}>
              <input
                aria-label={`Field ${index + 1} name`}
                className={styles.key}
                value={item.key}
                maxLength={LIMITS.fieldKey}
                list={listId}
                autoComplete="off"
                placeholder="Name"
                aria-invalid={errors[item.id] ? true : undefined}
                aria-describedby={errors[item.id] ? `${listId}-${item.id}` : undefined}
                onChange={(event) => update(item.id, { key: event.target.value })}
              />
              <input
                aria-label={`${name(item, index)} value`}
                className={styles.value}
                value={item.value}
                maxLength={LIMITS.fieldValue}
                autoComplete="off"
                placeholder="Value"
                onChange={(event) => update(item.id, { value: event.target.value })}
              />
              <div className={styles.rowActions}>
                <button
                  type="button"
                  aria-label={`Move ${name(item, index)} up`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move ${name(item, index)} down`}
                  disabled={index === rows.length - 1}
                  onClick={() => move(index, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${name(item, index)}`}
                  onClick={() => onChange(rows.filter((other) => other.id !== item.id))}
                >
                  ×
                </button>
              </div>
              {errors[item.id] && (
                <p id={`${listId}-${item.id}`} className={styles.error}>
                  {errors[item.id]}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
      <button
        type="button"
        className={styles.secondary}
        disabled={rows.length >= LIMITS.fields}
        onClick={() => onChange([...rows, row()])}
      >
        Add field
      </button>
    </fieldset>
  )
}
