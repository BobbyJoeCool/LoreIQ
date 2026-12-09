// The banner that reports a problem (server or Ollama down, a reply that failed) with Retry.
import type { ReactNode } from 'react'
import type { Banner } from '../chat/bannerMessage'
import styles from './StatusBanner.module.css'

type Props = {
  banner: Banner | null
  checking: boolean
  onRetry: () => void
  /** Another way to fix the problem, beside Retry (Start Ollama, say). */
  action?: ReactNode
}

/** Renders `code` spans for text in backticks, so commands stand out. */
function withCode(text: string) {
  return text.split(/(`[^`]+`)/).map((part, index) =>
    part.startsWith('`') ? <code key={index}>{part.slice(1, -1)}</code> : part,
  )
}

/**
 * The problem banner, with Retry (showing Checking… while it checks) and any other fix beside it;
 * nothing without a problem.
 */
export function StatusBanner({ banner, checking, onRetry, action }: Props) {
  if (!banner) return null
  return (
    <div className={styles.banner} role="alert" data-kind={banner.kind}>
      <p className={styles.text}>{withCode(banner.text)}</p>
      {action}
      <button type="button" className={styles.retry} onClick={onRetry} disabled={checking}>
        {checking ? 'Checking…' : 'Retry'}
      </button>
    </div>
  )
}
