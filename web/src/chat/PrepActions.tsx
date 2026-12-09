// The Prep actions on an empty chat (step 6.1): Consequences, Loose threads,
// Stress test, Generate and Recap to prep, from the pack. One with something to
// ask opens a small form (what's typed in the message box fills its text); one
// without starts at once. Actions that read recaps wait for the campaign to have one.
import { useId, useState, type FormEvent } from 'react'
import type { PrepAction, PrepStart, Recap } from '../api/client'
import { usePrepActions, useRecaps } from '../api/queries'
import formStyles from '../campaigns/CampaignForm.module.css'
import { Dialog } from '../ui/Dialog'
import styles from './QuickStart.module.css'
import { MAX_ACTION_INPUT } from './useChat'

type Props = {
  campaignId: number
  /** What's typed in the message box: an action's text starts from it. */
  draft: string
  disabled: boolean
  onRun: (action: PrepAction, start: PrepStart, recapName?: string) => void
}

/** Whether the action reads the campaign's session recaps. */
const readsRecaps = (action: PrepAction) => action.lore !== 'search'
/** Whether the action asks the DM something first (an input, a choice or a recap), so it opens a dialog. */
const asksSomething = (action: PrepAction) =>
  action.input !== null || action.choices.length > 0 || action.lore === 'recap'

/**
 * The Prep actions under an empty chat. One that asks something opens its dialog; one that reads
 * recaps waits until the campaign has one.
 */
export function PrepActions({ campaignId, draft, disabled, onRun }: Props) {
  const actions = usePrepActions()
  const recaps = useRecaps(campaignId)
  const [open, setOpen] = useState<PrepAction | null>(null)
  if (!actions.data?.length) return null
  const noRecaps = recaps.isSuccess && recaps.data.length === 0

  /** Run the action, or open its dialog when it asks something first. */
  function choose(action: PrepAction) {
    if (asksSomething(action)) setOpen(action)
    else onRun(action, { action: action.id })
  }

  return (
    <div className={styles.start}>
      <p className={styles.hint}>Or prep for the next session:</p>
      <div className={styles.buttons} role="group" aria-label="Prep actions">
        {actions.data.map((action) => (
          <button
            key={action.id}
            type="button"
            className={styles.quick}
            disabled={disabled || (readsRecaps(action) && (!recaps.isSuccess || noRecaps))}
            onClick={() => choose(action)}
          >
            {`${action.icon} ${action.label}`.trim()}
          </button>
        ))}
      </div>
      {noRecaps && (
        <p className={styles.muted}>
          {actions.data.filter(readsRecaps).map((action) => action.label).join(' and ')} need a session
          recap in the lore.
        </p>
      )}
      {open && (
        <ActionDialog
          action={open}
          draft={draft}
          recaps={recaps.data ?? []}
          onClose={() => setOpen(null)}
          onStart={(start, recapName) => {
            setOpen(null)
            onRun(open, start, recapName)
          }}
        />
      )}
    </div>
  )
}

/**
 * The dialog for a Prep action that asks something: its choices, its question (prefilled with the
 * draft) or which recap to read.
 */
function ActionDialog({
  action,
  draft,
  recaps,
  onClose,
  onStart,
}: {
  action: PrepAction
  draft: string
  recaps: Recap[]
  onClose: () => void
  onStart: (start: PrepStart, recapName?: string) => void
}) {
  const [text, setText] = useState(draft.slice(0, MAX_ACTION_INPUT))
  const [choice, setChoice] = useState<string | null>(null)
  const [recapId, setRecapId] = useState(recaps.at(-1)?.id ?? null)
  const [problem, setProblem] = useState<string | null>(null)
  const ids = { input: useId(), recap: useId(), error: useId() }
  const input = action.input

  /** Start the action with the answers, or say what's still missing. */
  function submit(event: FormEvent) {
    event.preventDefault()
    if (action.choices.length && choice === null) {
      setProblem(`Choose what to ${action.label.toLowerCase()}.`)
      return
    }
    if (input?.required && !text.trim()) {
      setProblem(`Answer “${input.label}”.`)
      return
    }
    const start: PrepStart = { action: action.id }
    if (input) start.input = text.trim()
    if (choice !== null) start.choice = choice
    const recap = action.lore === 'recap' ? recaps.find((item) => item.id === recapId) : undefined
    if (recap) start.recap_id = recap.id
    onStart(start, recap?.name)
  }

  return (
    <Dialog title={`${action.icon} ${action.label}`.trim()} onClose={onClose}>
      <form className={`${formStyles.form} ${styles.dialogForm}`} onSubmit={submit} noValidate>
        {action.choices.length > 0 && (
          <fieldset className={styles.choices}>
            <legend>What to {action.label.toLowerCase()}</legend>
            {action.choices.map((item) => (
              <label key={item}>
                <input
                  type="radio"
                  name="choice"
                  value={item}
                  checked={choice === item}
                  onChange={() => {
                    setChoice(item)
                    setProblem(null)
                  }}
                />{' '}
                {item}
              </label>
            ))}
          </fieldset>
        )}
        {action.lore === 'recap' && (
          <div className={formStyles.field}>
            <label htmlFor={ids.recap}>Recap</label>
            <select
              id={ids.recap}
              value={recapId ?? ''}
              onChange={(event) => setRecapId(Number(event.target.value))}
            >
              {recaps.map((recap) => (
                <option key={recap.id} value={recap.id}>
                  {recap.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {input && (
          <div className={formStyles.field}>
            <label htmlFor={ids.input}>
              {input.label}
              {!input.required && (
                <>
                  {' '}
                  <span className={formStyles.optional}>(optional)</span>
                </>
              )}
            </label>
            <textarea
              id={ids.input}
              value={text}
              rows={3}
              maxLength={MAX_ACTION_INPUT}
              placeholder={input.placeholder}
              onChange={(event) => {
                setText(event.target.value)
                setProblem(null)
              }}
            />
          </div>
        )}
        {problem && (
          <p id={ids.error} className={formStyles.error} role="alert">
            {problem}
          </p>
        )}
        <div className={formStyles.actions}>
          <button type="button" className={formStyles.secondary} onClick={onClose}>
            Cancel
          </button>
          <button type="submit">Start</button>
        </div>
      </form>
    </Dialog>
  )
}
