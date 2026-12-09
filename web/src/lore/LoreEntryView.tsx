// /campaigns/:id/lore/:entryId: one entry, with Edit and Delete, or, for a note
// from the vault, Open in Obsidian.
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { ApiUnreachableError, hasCode, type LoreEntry } from '../api/client'
import { useDeleteLore, useLoreEntry, useLoreTypes, useVault } from '../api/queries'
import { Dialog } from '../ui/Dialog'
import { MarkdownView } from '../ui/MarkdownView'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { parseId } from '../ui/parseId'
import { QueryProblem } from '../ui/QueryProblem'
import { AlsoInVaultBadge, DmOnlyBadge, TagList } from './bits'
import { EntryNotFound } from './EntryNotFound'
import formStyles from './LoreEditor.module.css'
import styles from './LoreEntryView.module.css'
import { lorePath, useLoreCampaign } from './useLoreCampaign'
import { readableVaultBody, type LinkTo } from './vaultBody'
import { obsidianLink } from './vaultPaths'

/** The page for the entry in the URL. */
export function LoreEntryView() {
  const campaign = useLoreCampaign()
  const entryId = parseId(useParams().entryId)
  if (entryId === null) return <EntryNotFound campaignId={campaign.id} />
  return <Entry key={entryId} campaignId={campaign.id} entryId={entryId} />
}

/**
 * An entry's page: its name, type, aliases, tags, fields and body, with Edit and Delete (or, for a
 * vault note, where to edit it).
 */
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
            {data.also_in_vault && <AlsoInVaultBadge />}
          </p>
          {data.vault_file !== null && (
            <p className={styles.source}>
              From the vault: <code>{data.vault_file}</code>
            </p>
          )}
          {data.aliases.length > 0 && (
            <p className={styles.aliases}>Also known as {data.aliases.join(', ')}</p>
          )}
          {data.link_aliases.length > 0 && (
            <p className={styles.aliases}>Called in your notes: {data.link_aliases.join(', ')}</p>
          )}
          <TagList tags={data.tags} />
        </div>
        {data.vault_file !== null ? (
          <div className={styles.actions}>
            <OpenInObsidian campaignId={campaignId} file={data.vault_file} />
          </div>
        ) : (
          <div className={styles.actions}>
            <Link to={lorePath(campaignId, `${entryId}/edit`)} className={styles.button}>
              Edit
            </Link>
            <button type="button" data-danger onClick={() => setDeleting(true)}>
              Delete
            </button>
          </div>
        )}
      </header>

      {data.fields.length > 0 && (
        <table className={styles.fields}>
          <caption className="visually-hidden">Fields</caption>
          <tbody>
            {/* A vault note's infobox can repeat a key, so rows are keyed by position. */}
            {data.fields.map((field, index) => (
              <tr key={index}>
                <th scope="row">{field.key}</th>
                <td>{field.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {data.body.trim() ? (
        <MarkdownView
          text={data.vault_file === null ? data.body : readableVaultBody(data.body, linkTo(campaignId, data))}
        />
      ) : (
        <p className={pageStyles.muted}>No notes yet.</p>
      )}

      {data.backlinks.length > 0 && (
        <section className={styles.backlinks} aria-labelledby={`linked-from-${data.id}`}>
          <h3 id={`linked-from-${data.id}`} className={styles.subheading}>
            Linked from
          </h3>
          <ul>
            {data.backlinks.map((link) => (
              <li key={link.id}>
                <Link to={lorePath(campaignId, String(link.id))}>{link.name}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {deleting && <DeleteEntryDialog entry={data} onClose={() => setDeleting(false)} />}
    </Page>
  )
}

/**
 * A wikilink target as looked up. It's matched as written: the API lists every spelling a note
 * uses, so no case folding is needed (and JavaScript's differs from the server's).
 */
const targetKey = (target: string) => target.normalize('NFC')

/** Where each of the entry's wikilinks leads: its resolved entry's page. */
function linkTo(campaignId: number, entry: LoreEntry): LinkTo {
  const resolved = new Map(
    entry.links.flatMap((link) =>
      link.entry_id === null ? [] : [[targetKey(link.target), link.entry_id] as const],
    ),
  )
  return (target) => {
    const id = resolved.get(targetKey(target))
    return id === undefined ? null : lorePath(campaignId, String(id))
  }
}

/** Vault entries are edited in Obsidian (D41). The link names the note's file by
 *  its absolute path, which Obsidian opens in whichever vault holds it. */
function OpenInObsidian({ campaignId, file }: { campaignId: number; file: string }) {
  const vault = useVault(campaignId)
  const root = vault.data?.path
  if (!root) return null
  const href = obsidianLink(root, file)
  return (
    <a href={href} className={styles.button}>
      Open in Obsidian
    </a>
  )
}

/** One confirmation for a single entry (D36); campaigns need the typed name. */
function DeleteEntryDialog({ entry, onClose }: { entry: LoreEntry; onClose: () => void }) {
  const remove = useDeleteLore(entry.campaign_id)
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)

  /** Delete the entry and go back to the list, or say why it couldn't be deleted. */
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
