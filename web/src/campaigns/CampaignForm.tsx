// Create or edit a campaign: a name and an optional description.
import { useId, useState, type FormEvent } from 'react'
import { ApiUnreachableError, hasCode, type Campaign } from '../api/client'
import styles from './CampaignForm.module.css'
import { MAX_CAMPAIGN_DESCRIPTION, MAX_CAMPAIGN_NAME } from './campaign'

export type CampaignValues = { name: string; description: string }

type Props = {
  initial?: CampaignValues
  submitLabel: string
  save: (values: CampaignValues) => Promise<Campaign>
  onSaved: (campaign: Campaign) => void
  onCancel?: () => void
}

/**
 * The campaign form (name and description), for creating and renaming. Shows a taken name under the
 * Name field and other failures under the form.
 */
export function CampaignForm({ initial, submitLabel, save, onSaved, onCancel }: Props) {
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [saving, setSaving] = useState(false)
  const [nameError, setNameError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const ids = { name: useId(), nameError: useId(), description: useId(), hint: useId() }

  /** Save the trimmed name and description; a taken name or another failure shows its message. */
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim() || saving) return
    setSaving(true)
    setNameError(null)
    setFormError(null)
    try {
      const campaign = await save({ name: name.trim(), description: description.trim() })
      onSaved(campaign)
    } catch (error) {
      if (hasCode(error, 'campaign_name_taken')) setNameError(error.message)
      else if (error instanceof ApiUnreachableError)
        setFormError("Can't reach the LoreIQ server. Make sure it's running, then try again.")
      else setFormError(`Couldn't save the campaign: ${(error as Error).message}`)
      setSaving(false)
    }
  }

  return (
    <form className={styles.form} onSubmit={(event) => void submit(event)} noValidate>
      <div className={styles.field}>
        <label htmlFor={ids.name}>Name</label>
        <input
          id={ids.name}
          value={name}
          maxLength={MAX_CAMPAIGN_NAME}
          autoComplete="off"
          required
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? ids.nameError : undefined}
          onChange={(event) => {
            setName(event.target.value)
            setNameError(null)
          }}
        />
        {nameError && (
          <p id={ids.nameError} className={styles.error}>
            {nameError}
          </p>
        )}
      </div>
      <div className={styles.field}>
        <label htmlFor={ids.description}>
          Description <span className={styles.optional}>(optional)</span>
        </label>
        <textarea
          id={ids.description}
          value={description}
          rows={4}
          maxLength={MAX_CAMPAIGN_DESCRIPTION}
          aria-describedby={ids.hint}
          onChange={(event) => setDescription(event.target.value)}
        />
        <p id={ids.hint} className={styles.hint}>
          The Co-DM reads this. A few lines on the setting and tone help it fit your game.
        </p>
      </div>
      {formError && (
        <p className={styles.error} role="alert">
          {formError}
        </p>
      )}
      <div className={styles.actions}>
        {onCancel && (
          <button type="button" className={styles.secondary} onClick={onCancel}>
            Cancel
          </button>
        )}
        <button type="submit" disabled={!name.trim() || saving}>
          {saving ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  )
}
