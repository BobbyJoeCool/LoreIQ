import { useCallback } from 'react'
import { bannerMessage } from './bannerMessage'
import styles from './ChatScreen.module.css'
import { Composer } from './Composer'
import { MessageList } from './MessageList'
import { StatusBanner } from '../ui/StatusBanner'
import { useChat } from './useChat'
import { useStatus } from './useStatus'

export function ChatScreen() {
  const status = useStatus()
  const chat = useChat({ onFailure: status.refresh })
  const banner = bannerMessage(status.status, status.apiReachable, chat.problem)

  const retry = useCallback(() => {
    chat.clearProblem()
    void status.refresh()
  }, [chat, status])

  return (
    <div className={styles.screen}>
      <StatusBanner banner={banner} checking={status.checking} onRetry={retry} />
      <div className={styles.messages}>
        <MessageList turns={chat.turns} streaming={chat.streaming} />
      </div>
      <Composer
        draft={chat.draft}
        streaming={chat.streaming}
        onChange={chat.setDraft}
        onSend={() => void chat.send()}
        onStop={chat.stop}
      />
    </div>
  )
}
