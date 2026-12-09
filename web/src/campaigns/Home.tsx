// The start page.
import { Navigate } from 'react-router'
import { useCampaigns } from '../api/queries'
import { Loading, Page } from '../ui/Page'
import { QueryProblem } from '../ui/QueryProblem'
import { FirstRun } from './FirstRun'

/** `/`: the most recently opened campaign's chat, or the first-run screen (D35). */
export function Home() {
  // Wait for the server's current order, not this tab's cached one: another
  // device may have opened a different campaign since (D35). Only the fetch on
  // arrival counts; later background refreshes leave the first-run form alone.
  const campaigns = useCampaigns({ fresh: true })
  if (campaigns.isPending || !campaigns.isFetchedAfterMount) return <Loading what="campaigns" />
  if (campaigns.isError) {
    return (
      <Page>
        <QueryProblem
          error={campaigns.error}
          retrying={campaigns.isFetching}
          onRetry={() => void campaigns.refetch()}
        />
      </Page>
    )
  }
  const [latest] = campaigns.data
  if (!latest) return <FirstRun />
  return <Navigate to={`/campaigns/${latest.id}/chat`} replace />
}
