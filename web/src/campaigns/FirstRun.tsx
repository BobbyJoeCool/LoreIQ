// The first-run screen: create the first campaign.
import { useNavigate } from 'react-router'
import { useCreateCampaign } from '../api/queries'
import { Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { CampaignForm } from './CampaignForm'

/** `/` when there are no campaigns yet: one form, then straight into its chat. */
export function FirstRun() {
  const create = useCreateCampaign()
  const navigate = useNavigate()
  return (
    <Page>
      <h2 className={pageStyles.heading}>Welcome to LoreIQ</h2>
      <p className={pageStyles.muted}>
        LoreIQ keeps your campaign's lore and helps you prep and run sessions. Everything
        belongs to a campaign, so start with one.
      </p>
      <h3>Name your first campaign</h3>
      <CampaignForm
        submitLabel="Create campaign"
        save={create.mutateAsync}
        onSaved={(campaign) => navigate(`/campaigns/${campaign.id}/chat`)}
      />
    </Page>
  )
}
