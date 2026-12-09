// The campaign's Obsidian vault, at the top of the Lore tab: connect one, watch
// its import, re-scan it, change or disconnect it. Vault notes become read-only
// lore entries; they're edited in Obsidian.
import { useId, useState, type FormEvent } from 'react'
import {
  ApiUnreachableError,
  type ImportProgress,
  type SearchStatus,
  type VaultStatus,
} from '../api/client'
import { useClearVault, useRescanVault, useSetVault, useVault } from '../api/queries'
import { Dialog } from '../ui/Dialog'
import formStyles from './LoreEditor.module.css'
import styles from './VaultPanel.module.css'
import { folderName, samePath } from './vaultPaths'


/** A count of entries, such as "1 entry" or "3 entries". */
const entries = (count: number) => `${count} ${count === 1 ? 'entry' : 'entries'}`

/** What went wrong doing something with the vault, for the panel. */
function failureMessage(failure: unknown, doing: string): string {
  return failure instanceof ApiUnreachableError
    ? "Can't reach the LoreIQ server. Make sure it's running, then try again."
    : `Couldn't ${doing}: ${(failure as Error).message}`
}

/**
 * The Obsidian vault panel on the Lore tab: connect a vault, or show its status with Re-scan,
 * Change and Disconnect.
 */
export function VaultPanel({ campaignId }: { campaignId: number }) {
  const vault = useVault(campaignId)
  const [editing, setEditing] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [removing, setRemoving] = useState(false)

  if (vault.isPending) return null
  if (vault.isError) {
    return (
      <section className={styles.panel} aria-label="Obsidian vault">
        <p className={styles.problem}>
          Couldn't load the vault's status.{' '}
          <button type="button" className={styles.link} onClick={() => void vault.refetch()}>
            Retry
          </button>
        </p>
      </section>
    )
  }
  const status = vault.data

  return (
    <section className={styles.panel} aria-label="Obsidian vault">
      {editing ? (
        <VaultForm campaignId={campaignId} status={status} onDone={() => setEditing(false)} />
      ) : status.path === null ? (
        <NoVault
          canChange={status.can_change}
          imported={status.entry_count}
          onConnect={() => setEditing(true)}
          onRemove={() => setRemoving(true)}
        />
      ) : (
        <Connected
          campaignId={campaignId}
          status={status}
          path={status.path}
          onChange={() => setEditing(true)}
          onDisconnect={() => setDisconnecting(true)}
        />
      )}
      {disconnecting && status.path !== null && (
        <DisconnectDialog
          campaignId={campaignId}
          status={status}
          path={status.path}
          onClose={() => setDisconnecting(false)}
        />
      )}
      {removing && status.path === null && (
        <RemoveImportedDialog
          campaignId={campaignId}
          count={status.entry_count}
          onClose={() => setRemoving(false)}
        />
      )}
    </section>
  )
}

/** A count of notes, such as "1 note" or "3 notes". */
const notes = (count: number) => `${count} ${count === 1 ? 'note' : 'notes'}`

/** No vault folder. A campaign imported from a file can still hold vault notes
 *  (D158): connecting the same vault matches them, or the DM removes them. */
function NoVault({
  canChange,
  imported,
  onConnect,
  onRemove,
}: {
  canChange: boolean
  imported: number
  onConnect: () => void
  onRemove: () => void
}) {
  return (
    <div className={styles.row}>
      {imported > 0 ? (
        <p className={styles.text}>
          <strong>Obsidian vault.</strong> {notes(imported)} came from an Obsidian vault in the
          imported file. Connect that vault to keep them up to date, or remove them.
        </p>
      ) : (
        <p className={styles.text}>
          <strong>Obsidian vault.</strong> Import your campaign notes so the Co-DM can draw on them. They
          stay read-only here: you keep editing them in Obsidian.
        </p>
      )}
      {canChange ? (
        <div className={styles.actions}>
          <button type="button" onClick={onConnect}>
            Connect a vault
          </button>
          {imported > 0 && (
            <button type="button" data-danger onClick={onRemove}>
              Remove them
            </button>
          )}
        </div>
      ) : (
        <p className={styles.muted}>Connect one on the Mac that runs LoreIQ.</p>
      )}
    </div>
  )
}

/**
 * A connected vault: its folder, what the last import found, and the buttons to re-scan, change or
 * disconnect it.
 */
function Connected({
  campaignId,
  status,
  path,
  onChange,
  onDisconnect,
}: {
  campaignId: number
  status: VaultStatus
  path: string
  onChange: () => void
  onDisconnect: () => void
}) {
  const rescan = useRescanVault(campaignId)
  const [error, setError] = useState<string | null>(null)
  const progress = status.progress
  const running = progress?.state === 'running'

  /** Start importing the vault again, or say why it couldn't start. */
  async function startRescan() {
    setError(null)
    try {
      await rescan.mutateAsync()
    } catch (failure) {
      setError(failureMessage(failure, 're-scan the vault'))
    }
  }

  return (
    <>
      <div className={styles.row}>
        <div className={styles.text}>
          <p className={styles.title}>
            <strong>Vault: {folderName(path)}</strong>
          </p>
          <p className={styles.path} title={path}>
            {path}
          </p>
          <ImportLine status={status} />
          {!running && <SearchLine search={status.search} />}
        </div>
        <div className={styles.actions}>
          <button type="button" disabled={running || rescan.isPending} onClick={() => void startRescan()}>
            Re-scan
          </button>
          {status.can_change && (
            <>
              <button type="button" className={formStyles.secondary} onClick={onChange}>
                Change
              </button>
              <button type="button" data-danger onClick={onDisconnect}>
                Disconnect
              </button>
            </>
          )}
        </div>
      </div>
      {error && (
        <p className={formStyles.error} role="alert">
          {error}
        </p>
      )}
      {progress?.state === 'failed' && progress.error && (
        <p className={formStyles.error} role="alert">
          {progress.error}
        </p>
      )}
      {progress && progress.state !== 'running' && <ImportDetails progress={progress} />}
    </>
  )
}

/** The import's progress while it runs, or how the last one went. */
function ImportLine({ status }: { status: VaultStatus }) {
  const progress = status.progress
  if (progress?.state === 'running') {
    const label =
      progress.phase === 'scanning'
        ? 'Looking for notes…'
        : `Importing: ${progress.read} of ${progress.total} notes read`
    return (
      <div className={styles.progress} role="status">
        <span>
          {label}
          {progress.downloading > 0 &&
            ` · ${progress.downloading} ${progress.downloading === 1 ? 'note' : 'notes'} downloading from iCloud`}
        </span>
        <progress
          aria-label="Import progress"
          max={Math.max(progress.total, 1)}
          value={progress.phase === 'scanning' ? undefined : progress.read}
        />
      </div>
    )
  }
  const last = status.last_import
  if (!last) {
    return <p className={styles.muted}>{entries(status.entry_count)} imported so far.</p>
  }
  const when = new Date(last.finished_at).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  return (
    <p className={styles.muted} role="status">
      {last.notes} {last.notes === 1 ? 'note' : 'notes'} · imported {when}
      {last.warnings > 0 && ` · ${last.warnings} ${last.warnings === 1 ? 'warning' : 'warnings'}`}
    </p>
  )
}

/** A count of sections, such as "1 section" or "1,024 sections". */
const sections = (count: number) =>
  `${count.toLocaleString()} ${count === 1 ? 'section' : 'sections'}`

/** How far the campaign's lore is in the search index. Keyword search works at
 *  once; search by meaning needs every section embedded by the model. */
function SearchLine({ search }: { search: SearchStatus }) {
  if (search.chunks === 0) return null
  if (search.state === 'ready') {
    return <p className={styles.muted}>Search ready: {sections(search.chunks)} indexed.</p>
  }
  const done = `${search.embedded.toLocaleString()} of ${sections(search.chunks)} embedded`
  if (search.state === 'waiting') {
    return (
      <p className={styles.problem}>
        Search: {done}. {search.problem}
      </p>
    )
  }
  return (
    <div className={styles.progress} role="status">
      <span>Indexing for search: {done}…</span>
      <progress aria-label="Search indexing progress" max={search.chunks} value={search.embedded} />
    </div>
  )
}

/** The last import's counts, warnings, notes still downloading from iCloud, and skipped files. */
function ImportDetails({ progress }: { progress: ImportProgress }) {
  const { warnings, waiting, skipped } = progress
  return (
    <details className={styles.details}>
      <summary>Import details</summary>
      <p className={styles.muted}>
        {progress.added} added, {progress.updated} updated, {progress.unchanged} unchanged,{' '}
        {progress.removed} removed.
      </p>
      {warnings.length > 0 && (
        <>
          <h4 className={styles.subheading}>Warnings</h4>
          <ul className={styles.files} aria-label="Warnings">
            {warnings.map((warning, index) => (
              <li key={index}>
                <code>{warning.path}</code>: {warning.message}
              </li>
            ))}
          </ul>
        </>
      )}
      {waiting.length > 0 && (
        <>
          <h4 className={styles.subheading}>Waiting for iCloud to download</h4>
          <ul className={styles.files} aria-label="Waiting for iCloud">
            {waiting.map((path) => (
              <li key={path}>
                <code>{path}</code>
              </li>
            ))}
          </ul>
        </>
      )}
      {skipped.length > 0 && (
        <>
          <h4 className={styles.subheading}>Left out</h4>
          <ul className={styles.files} aria-label="Left out">
            {skipped.map((item) => (
              <li key={item.path}>
                <code>{item.path}</code>: {item.reason}
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  )
}

/** Connect a vault, or change the connected one. A different folder replaces the
 *  old vault's entries, so that is confirmed first, with the count (D66). */
function VaultForm({
  campaignId,
  status,
  onDone,
}: {
  campaignId: number
  status: VaultStatus
  onDone: () => void
}) {
  const save = useSetVault(campaignId)
  const [path, setPath] = useState(status.path ?? '')
  const [excludes, setExcludes] = useState(status.excludes.join('\n'))
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const pathId = useId()
  const pathHint = useId()
  const excludesId = useId()
  const excludesHint = useId()

  const replacing = status.path !== null && !samePath(path, status.path) && status.entry_count > 0

  /** Save the vault folder and its excludes, which starts an import. */
  async function submit() {
    setConfirming(false)
    setError(null)
    try {
      await save.mutateAsync({
        path: path.trim(),
        excludes: excludes
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      })
      onDone()
    } catch (failure) {
      setError(failureMessage(failure, 'connect the vault'))
    }
  }

  /** Check a path was given, then save it, asking first when it replaces another vault. */
  function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!path.trim()) {
      setError("Paste the vault folder's path.")
      return
    }
    if (replacing) setConfirming(true)
    else void submit()
  }

  return (
    <form className={formStyles.form} onSubmit={onSubmit} noValidate>
      <fieldset className={formStyles.lock} disabled={save.isPending}>
        <div className={formStyles.field}>
          <label htmlFor={pathId}>Vault folder</label>
          <input
            id={pathId}
            value={path}
            placeholder="/Users/you/Documents/My Campaign"
            aria-describedby={pathHint}
            aria-invalid={error ? true : undefined}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setPath(event.target.value)}
          />
          <p id={pathHint} className={formStyles.hint}>
            In Finder, right-click the vault folder, hold Option, and choose “Copy as Pathname”.
          </p>
        </div>
        <div className={formStyles.field}>
          <label htmlFor={excludesId}>Leave out (optional)</label>
          <textarea
            id={excludesId}
            rows={2}
            value={excludes}
            placeholder="Drafts/*"
            aria-describedby={excludesHint}
            spellCheck={false}
            onChange={(event) => setExcludes(event.target.value)}
          />
          <p id={excludesHint} className={formStyles.hint}>
            Folders or notes in the vault to skip, one per line. Templates, images and maps are
            already skipped.
          </p>
        </div>
        {error && (
          <p className={formStyles.error} role="alert">
            {error}
          </p>
        )}
        <div className={formStyles.actions}>
          <button type="button" className={formStyles.secondary} onClick={onDone}>
            Cancel
          </button>
          <button type="submit">
            {save.isPending ? 'Connecting…' : status.path === null ? 'Connect' : 'Save'}
          </button>
        </div>
      </fieldset>
      {confirming && status.path !== null && (
        <Dialog title="Change the vault" onClose={() => setConfirming(false)}>
          <div className={formStyles.form}>
            <p>
              The {entries(status.entry_count)} imported from {folderName(status.path)} will be
              removed from LoreIQ, and {folderName(path.trim())} will be imported instead. Your notes
              in Obsidian aren't changed.
            </p>
            <div className={formStyles.actions}>
              <button type="button" className={formStyles.secondary} onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button type="button" data-danger onClick={() => void submit()}>
                Change vault
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </form>
  )
}

/** Asks before disconnecting the vault, which removes its notes from the lore. */
function DisconnectDialog({
  campaignId,
  status,
  path,
  onClose,
}: {
  campaignId: number
  status: VaultStatus
  path: string
  onClose: () => void
}) {
  const clear = useClearVault(campaignId)
  const [error, setError] = useState<string | null>(null)

  /** Disconnect the vault, or say why it couldn't be. */
  async function confirm() {
    setError(null)
    try {
      await clear.mutateAsync()
      onClose()
    } catch (failure) {
      setError(failureMessage(failure, 'disconnect the vault'))
    }
  }

  return (
    <Dialog title="Disconnect the vault" onClose={onClose}>
      <div className={formStyles.form}>
        <p>
          Disconnect {folderName(path)}? The {entries(status.entry_count)} imported from it will be
          removed from LoreIQ. Your notes in Obsidian aren't changed.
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
          <button type="button" data-danger disabled={clear.isPending} onClick={() => void confirm()}>
            {clear.isPending ? 'Disconnecting…' : 'Disconnect'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

/** Remove the vault notes an imported campaign brought with it (no vault folder). */
function RemoveImportedDialog({
  campaignId,
  count,
  onClose,
}: {
  campaignId: number
  count: number
  onClose: () => void
}) {
  const clear = useClearVault(campaignId)
  const [error, setError] = useState<string | null>(null)

  /** Remove the imported notes, or say why they couldn't be. */
  async function confirm() {
    setError(null)
    try {
      await clear.mutateAsync()
      onClose()
    } catch (failure) {
      setError(failureMessage(failure, 'remove the notes'))
    }
  }

  return (
    <Dialog title="Remove the vault notes" onClose={onClose}>
      <div className={formStyles.form}>
        <p>
          Remove the {notes(count)} that came from an Obsidian vault? Lore you added in LoreIQ stays.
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
          <button type="button" data-danger disabled={clear.isPending} onClick={() => void confirm()}>
            {clear.isPending ? 'Removing…' : 'Remove'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
