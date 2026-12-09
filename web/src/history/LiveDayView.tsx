// /campaigns/:id/history/live/:dayId: a day of Live play, read-only, every card
// oldest first, cleared ones included. Expand still opens a card's option in the
// Prep chat (D138). On the Mac it can be renamed or deleted (D118).
import { Link, useNavigate, useOutletContext, useParams } from 'react-router'
import { hasCode, type Campaign } from '../api/client'
import { useDeleteLiveDay, useLiveDay, useQuickButtons, useRenameLiveDay } from '../api/queries'
import { viewOf } from '../live/cardView'
import { LiveCard } from '../live/LiveCard'
import { useExpandCard } from '../live/useExpandCard'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { parseId } from '../ui/parseId'
import { QueryProblem } from '../ui/QueryProblem'
import { HistoryActions } from './HistoryActions'
import styles from './History.module.css'
import { historyPath } from './historyPath'
import { lastActive, liveDayTitle } from './when'

/** The route for a day of Live play: the day, or Day not found for an id that can't be one. */
export function LiveDayView() {
  const campaign = useOutletContext<Campaign>()
  const dayId = parseId(useParams().dayId)
  if (dayId === null) return <DayNotFound campaignId={campaign.id} />
  return <LiveDayPage key={dayId} campaign={campaign} dayId={dayId} />
}

/** A day of Live play: its cards, with Expand into a new chat, and Rename and Delete on the Mac. */
function LiveDayPage({ campaign, dayId }: { campaign: Campaign; dayId: number }) {
  const day = useLiveDay(campaign.id, dayId)
  const buttons = useQuickButtons()
  const expandCard = useExpandCard(campaign)
  const rename = useRenameLiveDay(campaign.id)
  const remove = useDeleteLiveDay(campaign.id)
  const navigate = useNavigate()

  if (day.isPending) return <Loading what="the day" />
  if (hasCode(day.error, 'live_day_not_found')) return <DayNotFound campaignId={campaign.id} />
  if (day.isError) {
    return (
      <Page>
        <QueryProblem error={day.error} retrying={day.isFetching} onRetry={() => void day.refetch()} />
      </Page>
    )
  }
  const { data } = day
  const count = `${data.card_count} ${data.card_count === 1 ? 'card' : 'cards'}`
  const title = liveDayTitle(data)

  return (
    <Page>
      <p className={styles.back}>
        <Link to={historyPath(campaign.id)}>← All chats</Link>
      </p>
      <div className={styles.top}>
        <h2 className={pageStyles.heading}>{title}</h2>
        <HistoryActions
          what="Live day"
          title={title}
          deleteWarning={`Its ${count} ${data.card_count === 1 ? 'is' : 'are'} deleted too, including any still on the Live screen.`}
          rename={(newTitle) => rename.mutateAsync({ id: dayId, title: newTitle })}
          remove={() => remove.mutateAsync(dayId)}
          onDeleted={() => void navigate(historyPath(campaign.id))}
        />
      </div>
      <p className={styles.when}>
        Live play · {count} · last active <time dateTime={data.updated_at}>{lastActive(data.updated_at)}</time>
      </p>
      <div className={styles.cards}>
        {data.cards.map((saved) => {
          const card = viewOf(saved)
          return (
            <LiveCard
              key={saved.id}
              campaignId={campaign.id}
              card={card}
              quickButton={buttons.data?.find((button) => button.id === saved.button)}
              onExpand={(option) => expandCard.askExpand(card, option)}
            />
          )
        })}
      </div>
      {expandCard.dialog}
    </Page>
  )
}

/** The page for a Live day that doesn't exist, with a link to History. */
function DayNotFound({ campaignId }: { campaignId: number }) {
  return (
    <Page>
      <h2 className={pageStyles.heading}>Day not found</h2>
      <p className={pageStyles.muted}>
        It may have been deleted. <Link to={historyPath(campaignId)}>See all chats</Link>.
      </p>
    </Page>
  )
}
