// /campaigns/:id/history/:conversationId: a saved chat, read-only, with each
// reply's sources. Continuing an older chat comes in v1.4.0 (D121). On the Mac
// it can be renamed or deleted (D118).
import { useMemo } from 'react'
import { Link, useNavigate, useOutletContext, useParams } from 'react-router'
import { hasCode, type Campaign } from '../api/client'
import {
  useConversation,
  useConversations,
  useDeleteConversation,
  useRenameConversation,
} from '../api/queries'
import { conversationKey, useChatStore } from '../chat/chatStore'
import { MessageList } from '../chat/MessageList'
import { savedTurns } from '../chat/useChat'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { parseId } from '../ui/parseId'
import { QueryProblem } from '../ui/QueryProblem'
import { useCurrentChatId } from './currentChat'
import { HistoryActions } from './HistoryActions'
import { ObsidianBadge } from './ObsidianBadge'
import styles from './History.module.css'
import { historyPath } from './historyPath'
import { lastActive } from './when'

/** The route for a saved chat: the chat, or Chat not found for an id that can't be one. */
export function HistoryChat() {
  const campaign = useOutletContext<Campaign>()
  const conversationId = parseId(useParams().conversationId)
  if (conversationId === null) return <ChatNotFound campaignId={campaign.id} />
  return <SavedChat key={conversationId} campaign={campaign} conversationId={conversationId} />
}

/**
 * A saved chat, read-only, with Rename and Delete on the Mac; the current chat links to the Chat
 * screen to continue it.
 */
function SavedChat({ campaign, conversationId }: { campaign: Campaign; conversationId: number }) {
  const chat = useConversation(campaign.id, conversationId)
  const chats = useConversations(campaign.id)
  const currentId = useCurrentChatId(campaign, chats.data)
  const turns = useMemo(() => (chat.data ? savedTurns(chat.data, counter()) : []), [chat.data])
  const rename = useRenameConversation(campaign.id)
  const remove = useDeleteConversation(campaign.id)
  const store = useChatStore()
  const navigate = useNavigate()

  /**
   * After deleting: if it was the current chat, the Chat screen's next message starts a new one.
   * Back to the list.
   */
  function deleted() {
    // This was the current chat, whether the Chat screen has it open or would
    // pick it up on loading: the Chat screen's next message starts a new one.
    if (conversationId === currentId) store.dispatch(conversationKey(campaign), { type: 'new' })
    void navigate(historyPath(campaign.id))
  }

  if (chat.isPending) return <Loading what="the chat" />
  if (hasCode(chat.error, 'conversation_not_found')) return <ChatNotFound campaignId={campaign.id} />
  if (chat.isError) {
    return (
      <Page>
        <QueryProblem error={chat.error} retrying={chat.isFetching} onRetry={() => void chat.refetch()} />
      </Page>
    )
  }

  return (
    <Page>
      <p className={styles.back}>
        <Link to={historyPath(campaign.id)}>← All chats</Link>
      </p>
      <div className={styles.top}>
        <h2 className={pageStyles.heading}>{chat.data.title}</h2>
        <HistoryActions
          what="chat"
          title={chat.data.title}
          deleteWarning={
            conversationId === currentId
              ? "Its messages are deleted too. It's your current chat, so the Chat screen starts a new one."
              : 'Its messages are deleted too.'
          }
          rename={(title) => rename.mutateAsync({ id: conversationId, title })}
          remove={() => remove.mutateAsync(conversationId)}
          onDeleted={deleted}
        />
      </div>
      <p className={styles.when}>
        Last active <time dateTime={chat.data.updated_at}>{lastActive(chat.data.updated_at)}</time>
        {chat.data.client === 'obsidian' && <ObsidianBadge />}
      </p>
      <div className={styles.messages}>
        <MessageList campaignId={campaign.id} turns={turns} streaming={false} follow={false} />
      </div>
      {conversationId === currentId ? (
        <p className={styles.note}>
          This is your current chat. <Link to={`/campaigns/${campaign.id}/chat`}>Continue it on the Chat screen</Link>.
        </p>
      ) : (
        <p className={styles.note}>Older chats are read-only. Continuing one is coming in a later version.</p>
      )}
    </Page>
  )
}

/** Turn ids for one saved chat: 1, 2, 3… */
function counter() {
  let last = 0
  return () => ++last
}

/** The page for a saved chat that doesn't exist, with a link to the list. */
function ChatNotFound({ campaignId }: { campaignId: number }) {
  return (
    <Page>
      <h2 className={pageStyles.heading}>Chat not found</h2>
      <p className={pageStyles.muted}>
        It may have been deleted. <Link to={historyPath(campaignId)}>See all chats</Link>.
      </p>
    </Page>
  )
}
