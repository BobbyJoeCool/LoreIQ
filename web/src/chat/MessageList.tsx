// The chat's turns, with a reply's Markdown, its sources and how it ended.
import { useEffect, useRef, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import styles from './MessageList.module.css'
import { Sources } from './Sources'
import type { Turn } from './useChat'

const NOTES: Partial<Record<Turn['state'], string>> = {
  stopped: 'Stopped',
  failed: 'Stopped early',
}

/**
 * The turns of a chat, following the newest as it streams in; the children show when there are no
 * turns yet.
 */
export function MessageList({
  campaignId,
  turns,
  streaming,
  loading = false,
  follow = true,
  children,
}: {
  campaignId: number
  turns: Turn[]
  streaming: boolean
  /** The campaign's last chat is still being fetched. */
  loading?: boolean
  /** Scroll to the newest text as it arrives. Off for a saved chat, read from the top. */
  follow?: boolean
  /** Shown under the empty conversation's text (the Chat screen's quick buttons). */
  children?: ReactNode
}) {
  const end = useRef<HTMLDivElement>(null)
  const last = turns.at(-1)

  // Keep the newest text in view as it streams in.
  useEffect(() => {
    if (follow) end.current?.scrollIntoView?.({ block: 'end' })
  }, [follow, turns.length, last?.content])

  if (turns.length === 0 && loading) {
    return (
      <div className={styles.empty} role="status">
        <p>Loading your last chat…</p>
      </div>
    )
  }

  if (turns.length === 0) {
    return (
      <div className={styles.empty}>
        <p>Ask your Co-DM for an NPC, a rumor, a twist or a name.</p>
        <p className={styles.hint}>Replies come as short options you can keep or drop.</p>
        {children}
      </div>
    )
  }

  return (
    <div className={styles.list} role="log" aria-label="Conversation" aria-busy={streaming}>
      {turns.map((turn) => (
        <article
          key={turn.id}
          className={turn.role === 'user' ? styles.user : styles.assistant}
          aria-label={turn.role === 'user' ? 'You' : 'Co-DM'}
          data-state={turn.state}
        >
          {turn.role === 'user' ? (
            <p className={styles.plain}>{turn.content}</p>
          ) : turn.content ? (
            // react-markdown renders no raw HTML, so model output can't inject markup.
            <div className={styles.markdown}>
              <Markdown>{turn.content}</Markdown>
            </div>
          ) : (
            <p className={styles.thinking}>Thinking…</p>
          )}
          {NOTES[turn.state] && <p className={styles.note}>{NOTES[turn.state]}</p>}
          {turn.sources && <Sources campaignId={campaignId} sources={turn.sources} />}
        </article>
      ))}
      <div ref={end} />
    </div>
  )
}
