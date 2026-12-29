// Who wrote a reply (#133): a small badge, and why when Ollama stepped in for HailIQ. Both are saved
// with the reply, so they're the same after a reload and in History.
import type { Answer } from '../api/client'
import styles from './AnsweredBy.module.css'

/**
 * The badge and, after a fallback, the notice.
 *
 * @param props.answer - Who wrote the reply; null for one saved before v1.2, which shows nothing.
 * @returns The line, or null.
 */
export function AnsweredBy({ answer }: { answer: Answer | null }) {
  if (!answer) return null
  const provider = answer.provider === 'hailiq' ? 'HailIQ' : 'Ollama'
  return (
    <p className={styles.line}>
      <span
        className={styles.badge}
        // The model's name can be long, so it's here and not in the badge.
        title={answer.model ? `Answered by ${answer.model}` : undefined}
      >
        {answer.via ? `${provider} · ${answer.via}` : provider}
      </span>
      {answer.fallback && <span>Ollama stepped in for HailIQ: {answer.fallback}</span>}
    </p>
  )
}
