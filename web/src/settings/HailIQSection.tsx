// Settings → HailIQ (#131): is it set up, does it answer, and the choices that go with every
// HailIQ reply. The key itself never reaches the browser. Turning HailIQ on for the first time
// asks for confirmation, once for both modes.
import { useId } from 'react'
import type { Device, HailIQChange, HailIQSettings } from '../api/client'
import { useChangeHailIQ, useHailIQ } from '../api/queries'
import formStyles from '../campaigns/CampaignForm.module.css'
import { Dialog } from '../ui/Dialog'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import styles from './SettingsScreen.module.css'

type PaidReplies = HailIQSettings['paid_replies']
type Privacy = HailIQSettings['privacy']

const PAID_REPLIES: Record<PaidReplies, { label: string; meaning: string }> = {
  free: {
    label: 'Free only',
    meaning: 'Only free models answer, so replies never cost money. If none can, Ollama answers.',
  },
  'free-first': {
    label: 'Free first',
    meaning: 'Free models answer when they can. When none can, a paid model does, and that costs money.',
  },
  paid: {
    label: 'Paid',
    meaning: 'Paid models answer, so every reply can cost money.',
  },
}

const PRIVACY: Record<Privacy, { label: string; meaning: string }> = {
  open: {
    label: 'Any provider',
    meaning: "Includes free providers that may keep what's sent or train their models on it.",
  },
  'no-train': {
    label: "Only providers that don't train on it",
    meaning:
      "Only providers whose terms say they don't train on what's sent. They may still keep it for a while.",
  },
}

/**
 * Settings' HailIQ section: how to set it up, or whether it answers and the choices for its
 * replies.
 *
 * @param props.settings - The saved choices, and whether HailIQ is set up.
 * @param props.device - Who's looking; only the Mac may change anything.
 * @returns The section.
 */
export function HailIQSection({
  settings,
  device,
}: {
  settings: HailIQSettings
  device: Device | undefined
}) {
  const headingId = useId()

  return (
    <section className={`${styles.section} ${styles.later}`} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.heading}>
        HailIQ
      </h3>
      <p className={formStyles.hint}>
        A gateway to models on the internet, for replies when this computer's own are too slow.
      </p>
      {settings.ready ? (
        <>
          <Reachable />
          <Choices settings={settings} canChange={device === 'mac'} />
        </>
      ) : (
        <p>
          Not set up. Add <code>HAILIQ_BASE_URL</code> and <code>HAILIQ_KEY</code> to{' '}
          <code>.env</code> on the Mac running LoreIQ, then restart LoreIQ.
        </p>
      )}
    </section>
  )
}

/**
 * Whether HailIQ answers, asked each time Settings opens.
 *
 * @returns The state, with Retry when something is wrong.
 */
function Reachable() {
  const hailiq = useHailIQ(true)

  if (hailiq.isPending) {
    return (
      <p className={pageStyles.muted} role="status">
        Checking…
      </p>
    )
  }
  if (hailiq.isError) {
    return (
      <QueryProblem
        error={hailiq.error}
        retrying={hailiq.isFetching}
        onRetry={() => void hailiq.refetch()}
      />
    )
  }
  if (hailiq.data.state === 'ok') return <p role="status">Set up, and answering.</p>
  return (
    <div className={styles.warning} role="alert">
      <p>{hailiq.data.message} Until that's fixed, Ollama answers for any mode set to HailIQ.</p>
      <button type="button" disabled={hailiq.isFetching} onClick={() => void hailiq.refetch()}>
        {hailiq.isFetching ? 'Checking…' : 'Retry'}
      </button>
    </div>
  )
}

/**
 * The paid replies and privacy choices, each with what it means. A change saves at once.
 *
 * @param props.settings - The saved choices.
 * @param props.canChange - Whether this device may change them.
 * @returns The two fields.
 */
function Choices({ settings, canChange }: { settings: HailIQSettings; canChange: boolean }) {
  const change = useChangeHailIQ()
  const paidId = useId()
  const privacyId = useId()
  const disabled = !canChange || change.isPending

  /** Save one of the choices. */
  const save = (fields: HailIQChange) => change.mutate(fields)

  return (
    <fieldset className={styles.card}>
      <legend className={styles.legend}>HailIQ replies</legend>
      <p className={formStyles.hint}>For Live and Prep alike.</p>
      <div className={formStyles.field}>
        <label htmlFor={paidId}>Paid replies</label>
        <select
          id={paidId}
          value={settings.paid_replies}
          disabled={disabled}
          aria-describedby={`${paidId}-hint`}
          onChange={(event) => save({ paid_replies: event.target.value as PaidReplies })}
        >
          {Object.entries(PAID_REPLIES).map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <p id={`${paidId}-hint`} className={formStyles.hint}>
          {PAID_REPLIES[settings.paid_replies].meaning}
          {settings.paid_replies !== 'free' &&
            " HailIQ has to allow paid use for LoreIQ's app, and its spending caps still apply."}
        </p>
      </div>
      <div className={formStyles.field}>
        <label htmlFor={privacyId}>Who may answer</label>
        <select
          id={privacyId}
          value={settings.privacy}
          disabled={disabled}
          aria-describedby={`${privacyId}-hint`}
          onChange={(event) => save({ privacy: event.target.value as Privacy })}
        >
          {Object.entries(PRIVACY).map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <p id={`${privacyId}-hint`} className={formStyles.hint}>
          {PRIVACY[settings.privacy].meaning}
        </p>
      </div>
      <div className={styles.footer}>
        <span role="status" className={styles.saved}>
          {change.isPending ? 'Saving…' : change.isSuccess ? 'Saved.' : ''}
        </span>
      </div>
      {change.error && (
        <p className={formStyles.error} role="alert">
          Couldn't save: {change.error.message}
        </p>
      )}
    </fieldset>
  )
}

/**
 * Asks before HailIQ is turned on for the first time, saying what gets sent.
 *
 * @param props.settings - The saved choices, so the dialog says who may see the notes.
 * @param props.saving - Whether the answer is being saved.
 * @param props.error - Why saving failed, or null.
 * @param props.onConfirm - Turns HailIQ on.
 * @param props.onCancel - Closes the dialog, changing nothing.
 * @returns The dialog.
 */
export function ConfirmHailIQ({
  settings,
  saving,
  error,
  onConfirm,
  onCancel,
}: {
  settings: HailIQSettings
  saving: boolean
  error: Error | null
  onConfirm: () => void
  onCancel: () => void
}) {
  /** Close, unless the answer is already being saved: by then it's too late to cancel. */
  const close = () => {
    if (!saving) onCancel()
  }

  return (
    <Dialog title="Send notes to HailIQ?" onClose={close}>
      <div className={formStyles.form}>
        <p>
          With HailIQ on, each reply sends your message, the chat so far and the campaign notes that
          match it to models on the internet. <strong>That includes DM-only notes.</strong>
        </p>
        <p>
          Providers allowed now: {PRIVACY[settings.privacy].label.toLowerCase()}.{' '}
          {PRIVACY[settings.privacy].meaning}
        </p>
        <p>LoreIQ asks this once, for Live and Prep together. Either can go back to Ollama any time.</p>
        {error && (
          <p className={formStyles.error} role="alert">
            Couldn't save: {error.message}
          </p>
        )}
        <div className={formStyles.actions}>
          <button
            type="button"
            className={formStyles.secondary}
            disabled={saving}
            onClick={close}
          >
            Cancel
          </button>
          <button type="button" disabled={saving} onClick={onConfirm}>
            {saving ? 'Turning on…' : 'Turn on HailIQ'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
