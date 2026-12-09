// /campaigns/:campaignId/*: loads the campaign, records it as opened (D35), and
// renders its section (Chat now; Lore in 2.3) or "Campaign not found".
import { useEffect, useRef } from 'react'
import { Link, Outlet, useParams } from 'react-router'
import { hasCode } from '../api/client'
import { useCampaign, useOpenCampaign } from '../api/queries'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import { parseCampaignId } from './campaign'

/** The route for one campaign: its screens, or Campaign not found for an id that can't be one. */
export function CampaignLayout() {
  const id = parseCampaignId(useParams().campaignId)
  if (id === null) return <CampaignNotFound />
  // Keyed, so nothing from one campaign's screens carries over into another's.
  return <CampaignScope key={id} id={id} />
}

/** Loads the campaign, records it as opened once loaded, and hands it to the campaign's screens. */
function CampaignScope({ id }: { id: number }) {
  const campaign = useCampaign(id)
  const { mutate: markOpened } = useOpenCampaign()
  const marked = useRef(false)
  const loaded = campaign.isSuccess

  useEffect(() => {
    if (!loaded || marked.current) return
    marked.current = true
    markOpened(id)
  }, [loaded, id, markOpened])

  if (campaign.isPending) return <Loading what="the campaign" />
  // Deleted (here or on another device): say so, even if it had loaded before.
  if (hasCode(campaign.error, 'campaign_not_found')) return <CampaignNotFound />
  // Loaded once: a later background refresh that fails (the server down when the
  // tab regains focus) keeps the screen, so the chat and its draft aren't lost.
  if (campaign.data) return <Outlet context={campaign.data} />
  return (
    <Page>
      <QueryProblem
        error={campaign.error}
        retrying={campaign.isFetching}
        onRetry={() => void campaign.refetch()}
      />
    </Page>
  )
}

/** The page for a campaign that doesn't exist, with a link to the list. */
function CampaignNotFound() {
  return (
    <Page>
      <h2 className={pageStyles.heading}>Campaign not found</h2>
      <p>
        It may have been deleted. <Link to="/campaigns">See all campaigns</Link>.
      </p>
    </Page>
  )
}
