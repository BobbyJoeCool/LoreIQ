// The Chat tab.
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect } from 'react'
import { useOutletContext } from 'react-router'
import type { Campaign } from '../api/client'
import { campaignKeys } from '../api/queries'
import { bannerMessage } from './bannerMessage'
import styles from './ChatScreen.module.css'
import { Composer } from './Composer'
import { MessageList } from './MessageList'
import { PrepActions } from './PrepActions'
import { QuickStart } from './QuickStart'
import { StartOllama } from '../ui/StartOllama'
import { StatusBanner } from '../ui/StatusBanner'
import { useChat } from './useChat'
import { useStatus } from './useStatus'

/** How often the status is checked again while Ollama is down. */
export const OLLAMA_RECHECK_MS = 5000

/** The chat in the campaign from the route (CampaignLayout provides it). */
export function ChatScreen() {
  const campaign = useOutletContext<Campaign>()
  const queryClient = useQueryClient()
  const status = useStatus()
  /**
   * After a failed send: check the status again, and reload the campaign in case it was deleted on
   * another device (the screen then says it's gone).
   */
  const onFailure = useCallback(() => {
    void status.refresh()
    // A campaign deleted on another device: reloading it turns this screen
    // into "Campaign not found".
    void queryClient.invalidateQueries({ queryKey: campaignKeys.one(campaign.id) })
  }, [status, queryClient, campaign.id])
  const chat = useChat(campaign, { onFailure })
  const banner = bannerMessage(status.status, status.apiReachable, chat.problem)
  // With Ollama down, sending can only fail, so Send, the quick buttons and the
  // Prep actions wait for it; what's typed stays (#99). Polled quietly meanwhile,
  // so they come back by themselves once Ollama answers.
  const ollamaDown = banner?.kind === 'ollama-unreachable'
  // A send that failed because Ollama was down leaves that failure behind; a
  // recheck that finds Ollama running clears it, or the controls would stay held.
  const { recheck } = status
  const { clearProblem } = chat
  const failedOnOllama = chat.problem?.code === 'ollama_unavailable'
  useEffect(() => {
    if (!ollamaDown) return
    const timer = setInterval(() => {
      void recheck().then((found) => {
        if (failedOnOllama && found?.ollama.reachable) clearProblem()
      })
    }, OLLAMA_RECHECK_MS)
    return () => clearInterval(timer)
  }, [ollamaDown, recheck, failedOnOllama, clearProblem])

  /** Clear the failure and check the status again (Retry, or Ollama started). */
  const retry = useCallback(() => {
    chat.clearProblem()
    void status.refresh()
  }, [chat, status])

  return (
    <div className={styles.screen}>
      <StatusBanner
        banner={banner}
        checking={status.checking}
        onRetry={retry}
        action={banner?.kind === 'ollama-unreachable' && <StartOllama onStarted={retry} />}
      />
      <div className={styles.toolbar}>
        <button
          type="button"
          className={styles.newChat}
          onClick={chat.newChat}
          disabled={chat.streaming || chat.turns.length === 0}
        >
          New chat
        </button>
      </div>
      <div className={styles.messages}>
        <MessageList
          campaignId={campaign.id}
          turns={chat.turns}
          streaming={chat.streaming}
          loading={!chat.loaded}
        >
          <QuickStart
            context={chat.draft}
            disabled={chat.streaming || !chat.loaded || ollamaDown}
            onTap={(button) => void chat.tap(button)}
          />
          <PrepActions
            campaignId={campaign.id}
            draft={chat.draft}
            disabled={chat.streaming || !chat.loaded || ollamaDown}
            onRun={(action, start, recapName) => void chat.runAction(action, start, recapName)}
          />
        </MessageList>
      </div>
      <Composer
        draft={chat.draft}
        streaming={chat.streaming}
        loading={!chat.loaded}
        waiting={ollamaDown ? 'Sending waits until Ollama is running.' : null}
        onChange={chat.setDraft}
        onSend={() => void chat.send()}
        onStop={chat.stop}
      />
    </div>
  )
}
