// The page for a lore entry that doesn't exist, or isn't in this campaign.
import { Link } from 'react-router'
import { Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { lorePath } from './useLoreCampaign'

/** Says the entry wasn't found, with a link back to the lore list. */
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
