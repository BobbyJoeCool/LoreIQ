// The quick buttons on an empty chat (#75): a fast way into Prep. A tap starts
// the conversation with the button's fuller Prep request, and whatever is typed
// in the message box goes with it as context. They go once the chat has a turn.
import type { QuickButton } from '../api/client'
import { useQuickButtons } from '../api/queries'
import styles from './QuickStart.module.css'
import { MAX_QUICK_CONTEXT } from './useChat'

/**
 * The quick buttons under an empty chat: a tap starts the chat with the button's Prep request, and
 * the typed text goes with it as context (when it's one line).
 */
export function QuickStart({
  context,
  disabled,
  onTap,
}: {
  /** What's typed in the message box, sent as the tap's context. */
  context: string
  disabled: boolean
  onTap: (button: QuickButton) => void
}) {
  const buttons = useQuickButtons()
  if (!buttons.data?.length) return null
  const tooLong = context.trim().length > MAX_QUICK_CONTEXT

  return (
    <div className={styles.start}>
      <p className={styles.hint}>
        Or start from a button. Anything typed in the box goes with it as context.
      </p>
      <div className={styles.buttons} role="group" aria-label="Quick buttons">
        {buttons.data.map((button) => (
          <button
            key={button.id}
            type="button"
            className={styles.quick}
            disabled={disabled || tooLong}
            onClick={() => onTap(button)}
          >
            {`${button.icon} ${button.label}`.trim()}
          </button>
        ))}
      </div>
      {tooLong && (
        <p className={styles.note} role="status">
          A button's context is one line, at most {MAX_QUICK_CONTEXT} characters. Shorten it, or
          press Send to ask in your own words.
        </p>
      )}
    </div>
  )
}
