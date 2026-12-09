// Rename and Delete for a saved chat or a Live day (D118). Only the Mac running
// LoreIQ may change the history; a paired phone sees neither button (D121).
import { useId, useState, type FormEvent } from 'react'
import { ApiUnreachableError, hasCode } from '../api/client'
import { useIsMac } from '../api/queries'
import formStyles from '../campaigns/CampaignForm.module.css'
import { Dialog } from '../ui/Dialog'
import styles from './History.module.css'

/** The longest title the server takes. */
export const MAX_TITLE = 80

type Props = {
  /** 'chat' or 'Live day', for the buttons' and dialogs' wording. */
  what: string
  /** The title shown now, which the rename box starts with. */
  title: string
  /** What else goes when it's deleted, after "Delete "<title>"?". */
  deleteWarning: string
  rename: (title: string) => Promise<unknown>
  remove: () => Promise<unknown>
  onDeleted: () => void
}

const UNREACHABLE = "Can't reach the LoreIQ server. Make sure it's running, then try again."

/** Rename and Delete for a saved chat or Live day, on the Mac only. */
export function HistoryActions(props: Props) {
  const isMac = useIsMac()
  const [open, setOpen] = useState<'rename' | 'delete' | null>(null)
  /** Close the open dialog. */
  const close = () => setOpen(null)
  if (!isMac) return null

  return (
    <div className={styles.actions}>
      <button type="button" onClick={() => setOpen('rename')}>
        Rename
      </button>
      <button type="button" data-danger onClick={() => setOpen('delete')}>
        Delete
      </button>
      {open === 'rename' && <RenameDialog {...props} onClose={close} />}
      {open === 'delete' && <DeleteDialog {...props} onClose={close} />}
    </div>
  )
}

/** The dialog that renames a saved chat or Live day. */
function RenameDialog({ what, title, rename, onClose }: Props & { onClose: () => void }) {
  const [typed, setTyped] = useState(title)
  const [saving, setSaving] = useState(false)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ids = { input: useId(), error: useId() }

  /** Save the title, spaces tidied; an empty one is refused. */
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    const cleaned = typed.replace(/\s+/g, ' ').trim()
    if (!cleaned) {
      setFieldError('Enter a title.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await rename(cleaned)
      onClose()
    } catch (failure) {
      setError(
        failure instanceof ApiUnreachableError
          ? UNREACHABLE
          : `Couldn't rename the ${what}: ${(failure as Error).message}`,
      )
      setSaving(false)
    }
  }

  return (
    <Dialog title={`Rename ${what}`} onClose={onClose}>
      <form className={formStyles.form} onSubmit={(event) => void submit(event)} noValidate>
        <div className={formStyles.field}>
          <label htmlFor={ids.input}>Title</label>
          <input
            id={ids.input}
            value={typed}
            maxLength={MAX_TITLE}
            autoComplete="off"
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? ids.error : undefined}
            onChange={(event) => {
              setTyped(event.target.value)
              setFieldError(null)
            }}
          />
          {fieldError && (
            <p id={ids.error} className={formStyles.error}>
              {fieldError}
            </p>
          )}
        </div>
        {error && (
          <p className={formStyles.error} role="alert">
            {error}
          </p>
        )}
        <div className={formStyles.actions}>
          <button type="button" className={formStyles.secondary} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** The dialog that confirms deleting a saved chat or Live day. */
function DeleteDialog({
  what,
  title,
  deleteWarning,
  remove,
  onDeleted,
  onClose,
}: Props & { onClose: () => void }) {
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** Delete it; one already deleted elsewhere counts as deleted. */
  async function confirm() {
    if (deleting) return
    setDeleting(true)
    setError(null)
    try {
      await remove()
    } catch (failure) {
      // Already deleted (on another tab): it's gone either way.
      if (!hasCode(failure, 'conversation_not_found') && !hasCode(failure, 'live_day_not_found')) {
        setError(
          failure instanceof ApiUnreachableError
            ? UNREACHABLE
            : `Couldn't delete the ${what}: ${(failure as Error).message}`,
        )
        setDeleting(false)
        return
      }
    }
    onClose()
    onDeleted()
  }

  return (
    <Dialog title={`Delete ${what}`} onClose={onClose}>
      <div className={formStyles.form}>
        <p>
          Delete “{title}”? {deleteWarning} This can't be undone.
        </p>
        {error && (
          <p className={formStyles.error} role="alert">
            {error}
          </p>
        )}
        <div className={formStyles.actions}>
          <button type="button" className={formStyles.secondary} onClick={onClose}>
            Cancel
          </button>
          <button type="button" data-danger disabled={deleting} onClick={() => void confirm()}>
            {deleting ? 'Deleting…' : `Delete ${what}`}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
