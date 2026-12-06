// /campaigns: every campaign, with open, rename and delete (on the Mac only), and
// "New campaign".
import { useState } from 'react'
import { Link } from 'react-router'
import type { Campaign } from '../api/client'
import { useCampaigns, useCreateCampaign, useDevice, useUpdateCampaign } from '../api/queries'
import { Dialog } from '../ui/Dialog'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import { CampaignForm } from './CampaignForm'
import styles from './CampaignList.module.css'
import { DeleteCampaignDialog } from './DeleteCampaignDialog'
import { loreCount } from './campaign'

type Editing = { kind: 'new' } | { kind: 'rename' | 'delete'; campaign: Campaign } | null

export function CampaignList() {
  const campaigns = useCampaigns()
  const create = useCreateCampaign()
  const update = useUpdateCampaign()
  // Deleting a campaign stays with the Mac running LoreIQ (D72).
  const device = useDevice()
  const [editing, setEditing] = useState<Editing>(null)
  const close = () => setEditing(null)

  if (campaigns.isPending) return <Loading what="campaigns" />

  return (
    <Page>
      <div className={styles.top}>
        <h2 className={pageStyles.heading}>Campaigns</h2>
        <button type="button" onClick={() => setEditing({ kind: 'new' })}>
          New campaign
        </button>
      </div>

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
            save={(values) => update.mutateAsync({ id: editing.campaign.id, ...values })}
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
