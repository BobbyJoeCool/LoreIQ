// /campaigns/:id/history: the campaign's saved chats and days of Live play, newest
// activity first. Each opens read-only on its own page, where the Mac can rename
// or delete it; the current chat's page links to the Chat screen to continue it
// (D119, D138, D118).
import { Link, useOutletContext } from 'react-router'
import type { Campaign } from '../api/client'
import { useConversations, useLiveDays } from '../api/queries'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import { useCurrentChatId } from './currentChat'
import { ObsidianBadge } from './ObsidianBadge'
import styles from './History.module.css'
import { historyPath, liveDayPath } from './historyPath'
import { lastActive, liveDayTitle } from './when'

type Entry = {
  key: string
  title: string
  updatedAt: string
  to: string
  tag?: 'Current' | 'Live'
  /** A chat held in the Obsidian plugin. */
  obsidian?: boolean
}

/** The History tab: saved chats and days of Live play, newest first, with the current chat marked. */
export function HistoryList() {
  const campaign = useOutletContext<Campaign>()
  const chats = useConversations(campaign.id)
  const days = useLiveDays(campaign.id)
  const currentId = useCurrentChatId(campaign, chats.data)

  if (chats.isPending || days.isPending) return <Loading what="your history" />
  if (chats.isError || days.isError) {
    /** Load both lists again. */
    const retry = () => void Promise.all([chats.refetch(), days.refetch()])
    return (
      <Page>
        <QueryProblem
          error={chats.error ?? days.error}
          retrying={chats.isFetching || days.isFetching}
          onRetry={retry}
        />
      </Page>
    )
  }

  const entries: Entry[] = [
    ...chats.data.map((chat): Entry => {
      const current = chat.id === currentId
      return {
        key: `chat-${chat.id}`,
        title: chat.title,
        updatedAt: chat.updated_at,
        to: historyPath(campaign.id, chat.id),
        tag: current ? 'Current' : undefined,
        obsidian: chat.client === 'obsidian',
      }
    }),
    ...days.data.map(
      (day): Entry => ({
        key: `live-${day.id}`,
        title: liveDayTitle(day),
        updatedAt: day.updated_at,
        to: liveDayPath(campaign.id, day.id),
        tag: 'Live',
      }),
    ),
  ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

  return (
    <Page>
      <h2 className={pageStyles.heading}>History</h2>
      {entries.length === 0 ? (
        <div className={styles.empty}>
          <p>
            Nothing saved yet. Every chat with your Co-DM, and every day of Live play, is saved here,
            newest first.
          </p>
          <Link to={`/campaigns/${campaign.id}/chat`} className={styles.button}>
            Start a chat
          </Link>
        </div>
      ) : (
        <ul className={styles.list} aria-label="Saved chats">
          {entries.map((entry) => (
            <li key={entry.key} className={styles.item}>
              <Link to={entry.to} className={styles.title}>
                {entry.title}
              </Link>
              <span className={styles.meta}>
                {entry.obsidian && <ObsidianBadge />}
                {entry.tag && (
                  <span className={entry.tag === 'Live' ? styles.live : styles.current}>{entry.tag}</span>
                )}
                <time dateTime={entry.updatedAt}>{lastActive(entry.updatedAt)}</time>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Page>
  )
}
