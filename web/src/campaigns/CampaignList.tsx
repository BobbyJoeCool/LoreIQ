// /campaigns: every campaign, with open and rename; download and delete (on the
// Mac only); "New campaign", and "Import campaign" from a downloaded file (Mac only).
import { useRef, useState, type ChangeEvent } from 'react'
import { Link } from 'react-router'
import { ApiUnreachableError, campaignExportUrl, type Campaign } from '../api/client'
import {
  useCampaigns,
  useCreateCampaign,
  useDevice,
  useImportCampaign,
  useUpdateCampaign,
} from '../api/queries'
import { Dialog } from '../ui/Dialog'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import { CampaignForm } from './CampaignForm'
import styles from './CampaignList.module.css'
import { DeleteCampaignDialog } from './DeleteCampaignDialog'
import { loreCount } from './campaign'

type Editing = { kind: 'new' } | { kind: 'rename' | 'delete'; campaign: Campaign } | null

/** The campaigns list: open, create, rename, download, import and (on the Mac) delete campaigns. */
export function CampaignList() {
  const campaigns = useCampaigns()
  const create = useCreateCampaign()
  const update = useUpdateCampaign()
  // Deleting a campaign stays with the Mac running LoreIQ (D72).
  const device = useDevice()
  const [editing, setEditing] = useState<Editing>(null)
  /** Close the open dialog. */
  const close = () => setEditing(null)
  const importFile = useImportCampaign()
  const picker = useRef<HTMLInputElement>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  /** Import the picked export file and say how it went. */
  async function onPicked(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = '' // so the same file can be picked again
    if (!file) return
    setNotice(null)
    try {
      const campaign = await importFile.mutateAsync(await file.text())
      setNotice({ ok: true, text: `Imported “${campaign.name}”.` })
    } catch (failure) {
      setNotice({
        ok: false,
        text:
          failure instanceof ApiUnreachableError
            ? "Can't reach the LoreIQ server. Make sure it's running, then try again."
            : `Couldn't import ${file.name}: ${(failure as Error).message}`,
      })
    }
  }

  if (campaigns.isPending) return <Loading what="campaigns" />

  return (
    <Page>
      <div className={styles.top}>
        <h2 className={pageStyles.heading}>Campaigns</h2>
        <div className={styles.topActions}>
          {device === 'mac' && (
            <>
              <button type="button" disabled={importFile.isPending} onClick={() => picker.current?.click()}>
                {importFile.isPending ? 'Importing…' : 'Import campaign'}
              </button>
              <input
                ref={picker}
                type="file"
                accept=".json,application/json"
                hidden
                aria-label="Campaign file to import"
                onChange={(event) => void onPicked(event)}
              />
            </>
          )}
          <button type="button" onClick={() => setEditing({ kind: 'new' })}>
            New campaign
          </button>
        </div>
      </div>
      {notice && (
        <p
          className={`${styles.notice} ${notice.ok ? pageStyles.muted : styles.problem}`}
          role={notice.ok ? 'status' : 'alert'}
        >
          {notice.text}
        </p>
      )}

      {campaigns.isError ? (
        <QueryProblem
          error={campaigns.error}
          retrying={campaigns.isFetching}
          onRetry={() => void campaigns.refetch()}
        />
      ) : campaigns.data.length === 0 ? (
        <p className={pageStyles.muted}>No campaigns yet. Create one to get started.</p>
      ) : (
        <>
        {device === 'paired' && (
          <p className={pageStyles.muted}>Campaigns can be deleted only on the Mac running LoreIQ.</p>
        )}
        <ul className={styles.list} aria-label="Campaigns">
          {campaigns.data.map((campaign) => (
            <li key={campaign.id} className={styles.item}>
              <div className={styles.summary}>
                <Link to={`/campaigns/${campaign.id}/chat`} className={styles.name}>
                  {campaign.name}
                </Link>
                {campaign.description && (
                  <p className={styles.description}>{campaign.description.split('\n')[0]}</p>
                )}
                <p className={styles.count}>{loreCount(campaign.lore_count)}</p>
              </div>
              <div className={styles.actions}>
                <button
                  type="button"
                  aria-label={`Rename ${campaign.name}`}
                  onClick={() => setEditing({ kind: 'rename', campaign })}
                >
                  Rename
                </button>
                {device === 'mac' && (
                  <a
                    className={styles.buttonLink}
                    href={campaignExportUrl(campaign.id)}
                    download
                    aria-label={`Download ${campaign.name}`}
                  >
                    Download
                  </a>
                )}
                {device === 'mac' && (
                  <button
                    type="button"
                    data-danger
                    aria-label={`Delete ${campaign.name}`}
                    onClick={() => setEditing({ kind: 'delete', campaign })}
                  >
                    Delete
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        </>
      )}

      {editing?.kind === 'new' && (
        <Dialog title="New campaign" onClose={close}>
          <CampaignForm
            submitLabel="Create campaign"
            save={create.mutateAsync}
            onSaved={close}
            onCancel={close}
          />
        </Dialog>
      )}
      {editing?.kind === 'rename' && (
        <Dialog title="Edit campaign" onClose={close}>
          <CampaignForm
            initial={editing.campaign}
            submitLabel="Save"
            save={(values) =>
              // The name goes only when it changed: a campaign named before names were
              // capped at 60 keeps its longer name while its description is edited.
              update.mutateAsync({
                id: editing.campaign.id,
                description: values.description,
                ...(values.name === editing.campaign.name ? {} : { name: values.name }),
              })
            }
            onSaved={close}
            onCancel={close}
          />
        </Dialog>
      )}
      {editing?.kind === 'delete' && (
        <DeleteCampaignDialog campaign={editing.campaign} onClose={close} />
      )}
    </Page>
  )
}
