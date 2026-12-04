// /campaigns/:id/lore/:entryId: one entry, read-only, with Edit and Delete.
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { ApiUnreachableError, hasCode, type LoreEntry } from '../api/client'
import { useDeleteLore, useLoreEntry, useLoreTypes } from '../api/queries'
import { Dialog } from '../ui/Dialog'
import { MarkdownView } from '../ui/MarkdownView'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { parseId } from '../ui/parseId'
import { QueryProblem } from '../ui/QueryProblem'
import { DmOnlyBadge, TagList } from './bits'
import { EntryNotFound } from './EntryNotFound'
import formStyles from './LoreEditor.module.css'
import styles from './LoreEntryView.module.css'
import { lorePath, useLoreCampaign } from './useLoreCampaign'

export function LoreEntryView() {
  const campaign = useLoreCampaign()
  const entryId = parseId(useParams().entryId)
  if (entryId === null) return <EntryNotFound campaignId={campaign.id} />
  return <Entry key={entryId} campaignId={campaign.id} entryId={entryId} />
}

function Entry({ campaignId, entryId }: { campaignId: number; entryId: number }) {
  const entry = useLoreEntry(campaignId, entryId)
  const types = useLoreTypes()
  const [deleting, setDeleting] = useState(false)

  if (entry.isPending) return <Loading what="the entry" />
  if (hasCode(entry.error, 'lore_entry_not_found')) return <EntryNotFound campaignId={campaignId} />
  if (entry.isError) {
    return (
      <Page>
        <QueryProblem error={entry.error} retrying={entry.isFetching} onRetry={() => void entry.refetch()} />
      </Page>
    )
  }
  const { data } = entry
  const label = types.data?.find((type) => type.type === data.type)?.label ?? data.type

  return (
    <Page>
      <p className={styles.back}>
        <Link to={lorePath(campaignId)}>← All lore</Link>
      </p>
      <header className={styles.header}>
        <div>
          <h2 className={pageStyles.heading}>{data.name}</h2>
          <p className={styles.meta}>
            <span>{label}</span>
            {data.dm_only && <DmOnlyBadge />}
          </p>
          {data.aliases.length > 0 && (
            <p className={styles.aliases}>Also known as {data.aliases.join(', ')}</p>
          )}
          <TagList tags={data.tags} />
        </div>
        <div className={styles.actions}>
          <Link to={lorePath(campaignId, `${entryId}/edit`)} className={styles.button}>
            Edit
          </Link>
          <button type="button" data-danger onClick={() => setDeleting(true)}>
            Delete
          </button>
        </div>
      </header>

      {data.fields.length > 0 && (
        <table className={styles.fields}>
          <caption className="visually-hidden">Fields</caption>
          <tbody>
            {data.fields.map((field) => (
              <tr key={field.key}>
                <th scope="row">{field.key}</th>
                <td>{field.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {data.body.trim() ? (
        <MarkdownView text={data.body} />
      ) : (
        <p className={pageStyles.muted}>No notes yet.</p>
      )}

      {deleting && <DeleteEntryDialog entry={data} onClose={() => setDeleting(false)} />}
    </Page>
  )
}

/** One confirmation for a single entry (D36); campaigns need the typed name. */
function DeleteEntryDialog({ entry, onClose }: { entry: LoreEntry; onClose: () => void }) {
  const remove = useDeleteLore(entry.campaign_id)
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)

  async function confirm() {
    setError(null)
    try {
      await remove.mutateAsync(entry.id)
      navigate(lorePath(entry.campaign_id), { replace: true })
    } catch (failure) {
      setError(
        failure instanceof ApiUnreachableError
          ? "Can't reach the LoreIQ server. Make sure it's running, then try again."
          : `Couldn't delete the entry: ${(failure as Error).message}`,
      )
    }
  }

  return (
    <Dialog title="Delete entry" onClose={onClose}>
      <div className={formStyles.form}>
        <p>Delete "{entry.name}"? This can't be undone.</p>
        {error && (
          <p className={formStyles.error} role="alert">
            {error}
          </p>
        )}
        <div className={formStyles.actions}>
          <button type="button" className={formStyles.secondary} onClick={onClose}>
            Cancel
          </button>
          <button type="button" data-danger disabled={remove.isPending} onClick={() => void confirm()}>
            {remove.isPending ? 'Deleting…' : 'Delete entry'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
