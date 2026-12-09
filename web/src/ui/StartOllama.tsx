// The Start Ollama button (D152, D154): on the Chat banner, Live's problem box and
// Settings. It shows only where LoreIQ can start Ollama (macOS, a local Ollama
// URL, Ollama installed); elsewhere the text around it says how to start Ollama.
import { useOllama, useStartOllama } from '../api/queries'
import styles from './StartOllama.module.css'

type Props = {
  /** Called once Ollama answers, e.g. to clear the problem and check again. */
  onStarted?: () => void
}

/**
 * The Start Ollama button beside a problem that says Ollama is down, shown only where LoreIQ can
 * start it. Reports a failed start beside the button.
 */
export function StartOllama({ onStarted }: Props) {
  const ollama = useOllama()
  const start = useStartOllama()

  // Shown beside a problem that says Ollama is down, so the problem decides when;
  // pressing it while Ollama already answers just reports it running.
  if (!ollama.data?.can_start) return null

  return (
    <span className={styles.start}>
      <button
        type="button"
        disabled={start.isPending}
        onClick={() => start.mutate(undefined, { onSuccess: () => onStarted?.() })}
      >
        {start.isPending ? 'Starting Ollama…' : 'Start Ollama'}
      </button>
      {start.error && (
        <span className={styles.error} role="alert">
          {start.error.message}
        </span>
      )}
    </span>
  )
}
