// Deleting a campaign destroys its lore with no undo, so the name must be typed (D36).
import { useId, useState, type FormEvent } from 'react'
import { ApiUnreachableError, type Campaign } from '../api/client'
import { useDeleteCampaign } from '../api/queries'
import { conversationKey, useChatStore } from '../chat/chatStore'
import { Dialog } from '../ui/Dialog'
import formStyles from './CampaignForm.module.css'
import { deleteWarning } from './campaign'

type Props = { campaign: Campaign; onClose: () => void; onDeleted?: () => void }

/** The dialog that deletes a campaign once its name is typed exactly. */
export function DeleteCampaignDialog({ campaign, onClose, onDeleted }: Props) {
  const remove = useDeleteCampaign()
  const chats = useChatStore()
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string | null>(null)
  const inputId = useId()
  const matches = typed.trim() === campaign.name

  /** Delete the campaign and forget its chat in this tab, or show why it couldn't be deleted. */
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!matches || remove.isPending) return
    setError(null)
    try {
      await remove.mutateAsync(campaign.id)
      chats.forget(conversationKey(campaign))
      onDeleted?.()
      onClose()
    } catch (failure) {
      setError(
        failure instanceof ApiUnreachableError
          ? "Can't reach the LoreIQ server. Make sure it's running, then try again."
          : `Couldn't delete the campaign: ${(failure as Error).message}`,
      )
    }
  }

  return (
    <Dialog title="Delete campaign" onClose={onClose}>
      <form className={formStyles.form} onSubmit={(event) => void submit(event)}>
        <p>{deleteWarning(campaign)}</p>
        <div className={formStyles.field}>
          <label htmlFor={inputId}>Type the campaign's name to confirm</label>
          <input
            id={inputId}
            value={typed}
            autoComplete="off"
            onChange={(event) => setTyped(event.target.value)}
          />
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
          <button type="submit" data-danger disabled={!matches || remove.isPending}>
            {remove.isPending ? 'Deleting…' : 'Delete campaign'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
