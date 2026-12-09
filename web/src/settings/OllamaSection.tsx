// Settings → Ollama (D152–D156): is Ollama running, did LoreIQ start it, and Start
// or Stop. LoreIQ stops only the Ollama it started (D153); Stop is Mac only, while
// a paired phone may Start (D154). Where LoreIQ can't start Ollama (not macOS, an
// Ollama on another machine, not installed) it says how instead.
import { useId } from 'react'
import type { Device, OllamaState } from '../api/client'
import { useOllama, useStartOllama, useStopOllama } from '../api/queries'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import styles from './SettingsScreen.module.css'

/** What Ollama's state means: running (and who stops it), or stopped. */
function stateText(ollama: OllamaState): string {
  if (ollama.state === 'running') {
    return ollama.managed
      ? 'Running. LoreIQ started it, and stops it when LoreIQ quits.'
      : 'Running outside LoreIQ (the Ollama app, brew services or a terminal), so stop it there.'
  }
  return 'Stopped.'
}

/** Why there's no Start button, when Ollama is stopped. */
function noStartText(ollama: OllamaState) {
  switch (ollama.control) {
    case 'not_installed':
      return (
        <>
          LoreIQ can't find Ollama on this Mac. Install it from{' '}
          <a href="https://ollama.com" target="_blank" rel="noreferrer">
            ollama.com
          </a>
          .
        </>
      )
    case 'remote':
      return <>Ollama is set to run on another machine, so start it there.</>
    case 'unsupported':
      return (
        <>
          LoreIQ starts Ollama only on macOS. Run <code>ollama serve</code> instead.
        </>
      )
    default:
      return null
  }
}

/**
 * Settings' Ollama section: whether Ollama is running, with Start and Stop on the Mac, and why a
 * start or stop failed.
 */
export function OllamaSection({ device }: { device: Device | undefined }) {
  const headingId = useId()
  const ollama = useOllama()
  const start = useStartOllama()
  const stop = useStopOllama()
  const busy = start.isPending || stop.isPending
  const problem = start.error ?? stop.error

  return (
    <section className={`${styles.section} ${styles.later}`} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.heading}>
        Ollama
      </h3>
      {ollama.isPending ? (
        <p className={pageStyles.muted} role="status">
          Checking…
        </p>
      ) : ollama.isError ? (
        <QueryProblem
          error={ollama.error}
          retrying={ollama.isFetching}
          onRetry={() => void ollama.refetch()}
        />
      ) : (
        <>
          <p role="status">{stateText(ollama.data)}</p>
          {ollama.data.state === 'stopped' && !ollama.data.can_start && (
            <p>{noStartText(ollama.data)}</p>
          )}
          <div className={styles.ollamaActions}>
            {ollama.data.state === 'stopped' && ollama.data.can_start && (
              <button type="button" disabled={busy} onClick={() => start.mutate()}>
                {start.isPending ? 'Starting Ollama…' : 'Start Ollama'}
              </button>
            )}
            {ollama.data.state === 'running' && ollama.data.managed && device === 'mac' && (
              <button type="button" data-danger disabled={busy} onClick={() => stop.mutate()}>
                {stop.isPending ? 'Stopping Ollama…' : 'Stop Ollama'}
              </button>
            )}
            <button
              type="button"
              disabled={busy || ollama.isFetching}
              onClick={() => void ollama.refetch()}
            >
              {ollama.isFetching ? 'Checking…' : 'Check again'}
            </button>
          </div>
          {problem && (
            <p className={styles.warning} role="alert">
              {problem.message}
            </p>
          )}
        </>
      )}
    </section>
  )
}
