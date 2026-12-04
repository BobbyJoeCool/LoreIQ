import { Link } from 'react-router'
import { Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { lorePath } from './useLoreCampaign'

export function EntryNotFound({ campaignId }: { campaignId: number }) {
  return (
    <Page>
      <h2 className={pageStyles.heading}>Entry not found</h2>
      <p>
        It may have been deleted, or it belongs to another campaign.{' '}
        <Link to={lorePath(campaignId)}>Back to the lore</Link>.
      </p>
    </Page>
  )
}
