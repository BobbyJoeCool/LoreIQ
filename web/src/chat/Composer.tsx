import type { KeyboardEvent } from 'react'
import styles from './Composer.module.css'
import { MAX_MESSAGE_LENGTH } from './useChat'

// The counter appears once a message gets close to the limit.
const COUNTER_FROM = MAX_MESSAGE_LENGTH - 500

type Props = {
  draft: string
  streaming: boolean
  /** Sending waits until the campaign's last chat has loaded. */
  loading?: boolean
  onChange: (text: string) => void
  onSend: () => void
  onStop: () => void
}

export function Composer({ draft, streaming, loading = false, onChange, onSend, onStop }: Props) {
  const canSend = draft.trim().length > 0 && !streaming && !loading

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends; Shift+Enter is a new line. Never send mid-composition (IME).
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (canSend) onSend()
    }
  }

  return (
    <form
      className={styles.composer}
      onSubmit={(event) => {
        event.preventDefault()
        if (canSend) onSend()
      }}
    >
      <textarea
        className={styles.input}
        aria-label="Message the Co-DM"
        placeholder="Ask for an NPC, a rumor, a twist…"
        rows={2}
        maxLength={MAX_MESSAGE_LENGTH}
        value={draft}
        disabled={streaming || loading}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className={styles.actions}>
        {draft.length >= COUNTER_FROM && (
          <span className={styles.counter} aria-live="polite">
            {draft.length.toLocaleString('en-US')} / {MAX_MESSAGE_LENGTH.toLocaleString('en-US')}
          </span>
        )}
        {streaming ? (
          <button type="button" className={styles.stop} onClick={onStop}>
            Stop
          </button>
        ) : (
          <button type="submit" className={styles.send} disabled={!canSend}>
            Send
          </button>
        )}
      </div>
    </form>
  )
}
