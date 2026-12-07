// /campaigns/:id/history: the campaign's saved chats, newest activity first.
// The current chat opens on the Chat screen, where it continues; older ones open
// read-only (D119).
import { Link, useOutletContext } from 'react-router'
import type { Campaign } from '../api/client'
import { useConversations } from '../api/queries'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import { useCurrentChatId } from './currentChat'
import styles from './History.module.css'
import { historyPath } from './historyPath'
import { lastActive } from './when'

export function HistoryList() {
  const campaign = useOutletContext<Campaign>()
  const chats = useConversations(campaign.id)
  const currentId = useCurrentChatId(campaign, chats.data)

  if (chats.isPending) return <Loading what="your chats" />
  if (chats.isError) {
    return (
      <Page>
        <QueryProblem error={chats.error} retrying={chats.isFetching} onRetry={() => void chats.refetch()} />
      </Page>
    )
  }

  return (
    <Page>
      <h2 className={pageStyles.heading}>History</h2>
      {chats.data.length === 0 ? (
        <div className={styles.empty}>
          <p>No saved chats yet. Every chat with your Co-DM is saved here, newest first.</p>
          <Link to={`/campaigns/${campaign.id}/chat`} className={styles.button}>
            Start a chat
          </Link>
        </div>
      ) : (
        <ul className={styles.list} aria-label="Saved chats">
          {chats.data.map((chat) => {
            const current = chat.id === currentId
            return (
              <li key={chat.id} className={styles.item}>
                <Link
                  to={current ? `/campaigns/${campaign.id}/chat` : historyPath(campaign.id, chat.id)}
                  className={styles.title}
                >
                  {chat.title}
                </Link>
                <span className={styles.meta}>
                  {current && <span className={styles.current}>Current</span>}
                  <time dateTime={chat.updated_at}>{lastActive(chat.updated_at)}</time>
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </Page>
  )
}
