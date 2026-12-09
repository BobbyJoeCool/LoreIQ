// /settings: each mode's model and how long it stays loaded (D89), Ollama's Start
// and Stop (D152–D154), and phone access (D55). A change saves at once; the server answers with the whole new state,
// memory check included. Only the Mac running LoreIQ may change them: a paired
// phone sees them read-only (D72, D113).
import { useId } from 'react'
import type {
  Device,
  Mode,
  ModeChange,
  ModelInfo,
  ModelSettings,
  ModeSettings,
} from '../api/client'
import { useChangeModelSettings, useDevice, useModelSettings } from '../api/queries'
import formStyles from '../campaigns/CampaignForm.module.css'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import { gigabytes, keepAliveLabel, memoryText, modelLabel } from './format'
import { OllamaSection } from './OllamaSection'
import { PhoneAccess } from './PhoneAccess'
import styles from './SettingsScreen.module.css'

const MODES: { mode: Mode; title: string; blurb: string }[] = [
  {
    mode: 'live',
    title: 'Live',
    blurb: 'The quick buttons at the table. Answers need to come in seconds, so a small model suits it.',
  },
  {
    mode: 'prep',
    title: 'Prep',
    blurb: 'The chat, between sessions. It can take a bigger, slower model.',
  },
]

/** The same model, whether or not the name spells out ":latest" (as Ollama treats it). */
function sameModel(a: string, b: string): boolean {
  /** A model name with its tag, adding ":latest" when it has none. */
  const full = (name: string) => (name.includes(':') ? name : `${name}:latest`)
  return full(a) === full(b)
}

/** The Settings tab: the models for Live and Prep, Ollama, and phone access. */
export function SettingsScreen() {
  const settings = useModelSettings()
  const device = useDevice()

  if (settings.isPending) return <Loading what="settings" />

  return (
    <Page>
      <h2 className={pageStyles.heading}>Settings</h2>
      {settings.isError ? (
        <QueryProblem
          error={settings.error}
          retrying={settings.isFetching}
          onRetry={() => void settings.refetch()}
        />
      ) : (
        <Models
          settings={settings.data}
          device={device}
          retrying={settings.isFetching}
          onRetry={() => void settings.refetch()}
        />
      )}
      <OllamaSection device={device} />
      {device === 'mac' && <PhoneAccess />}
    </Page>
  )
}

type ModelsProps = {
  settings: ModelSettings
  device: Device | undefined
  retrying: boolean
  onRetry: () => void
}

/** The Models section: a card for each mode, or why the installed models can't be listed. */
function Models({ settings, device, retrying, onRetry }: ModelsProps) {
  const canChange = device === 'mac'
  const headingId = useId()
  const ollamaOk = settings.ollama === 'ok'

  return (
    <section className={styles.section} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.heading}>
        Models
      </h3>
      <p className={formStyles.hint}>
        Each mode runs its own Ollama model. A change applies to the next request.
      </p>
      {device === 'paired' && (
        <p className={styles.readOnly}>Change these on the Mac running LoreIQ.</p>
      )}

      {!ollamaOk && (
        <div className={styles.warning} role="alert">
          {settings.ollama === 'unavailable' ? (
            <p>
              Can't reach Ollama, so the installed models can't be listed. Open the Ollama app (or
              run <code>ollama serve</code>), then press Retry.
            </p>
          ) : (
            <p>Ollama couldn't list the installed models. Press Retry to ask again.</p>
          )}
          <button type="button" disabled={retrying} onClick={onRetry}>
            {retrying ? 'Checking…' : 'Retry'}
          </button>
        </div>
      )}

      {MODES.map(({ mode, title, blurb }) => (
        <ModeCard
          key={mode}
          mode={mode}
          title={title}
          blurb={blurb}
          current={settings[mode]}
          models={settings.models}
          keepAlives={settings.keep_alives}
          ollamaOk={ollamaOk}
          canChange={canChange}
        />
      ))}

      {settings.memory && (
        <p
          className={settings.memory.fits ? styles.memory : styles.warning}
          role={settings.memory.fits ? undefined : 'alert'}
        >
          {memoryText(settings.memory)}
        </p>
      )}
    </section>
  )
}

type ModeCardProps = {
  mode: Mode
  title: string
  blurb: string
  current: ModeSettings
  models: ModelInfo[]
  keepAlives: ModelSettings['keep_alives']
  ollamaOk: boolean
  canChange: boolean
}

/**
 * One mode's card: its model and keep-alive (changeable on the Mac), whether the model fits in
 * memory, and a Saved note or error beside it.
 */
function ModeCard({
  mode,
  title,
  blurb,
  current,
  models,
  keepAlives,
  ollamaOk,
  canChange,
}: ModeCardProps) {
  // One per card, so "Saved" and any error show beside the mode they're about.
  const change = useChangeModelSettings()
  const modelId = useId()
  const keepAliveId = useId()
  const listed = models.find((model) => sameModel(model.name, current.model))
  const isDefault =
    sameModel(current.model, current.default_model) &&
    current.keep_alive === current.default_keep_alive

  /** Save a change to this mode's settings. */
  const save = (fields: ModeChange) => change.mutate({ mode, change: fields })

  return (
    <fieldset className={styles.card}>
      <legend className={styles.legend}>{title}</legend>
      <p className={formStyles.hint}>{blurb}</p>

      <div className={formStyles.field}>
        <label htmlFor={modelId}>Model</label>
        <select
          id={modelId}
          value={listed?.name ?? current.model}
          disabled={!canChange || !ollamaOk || change.isPending}
          onChange={(event) => save({ model: event.target.value })}
        >
          {!listed && (
            <option value={current.model}>
              {current.model}
              {current.installed === false ? ' (not installed)' : ''}
            </option>
          )}
          {models.map((model) => (
            <option key={model.name} value={model.name}>
              {modelLabel(model, mode)}
            </option>
          ))}
        </select>
        {current.installed === false && (
          <p className={formStyles.error} role="alert">
            "{current.model}" isn't installed, so {title} can't answer. Pick an installed model, or
            run <code>ollama pull {current.model}</code>.
          </p>
        )}
      </div>

      <div className={formStyles.field}>
        <label htmlFor={keepAliveId}>Keep loaded after use</label>
        <select
          id={keepAliveId}
          value={current.keep_alive}
          disabled={!canChange || change.isPending}
          onChange={(event) =>
            save({ keep_alive: event.target.value as ModeSettings['keep_alive'] })
          }
        >
          {keepAlives.map((keepAlive) => (
            <option key={keepAlive} value={keepAlive}>
              {keepAliveLabel(keepAlive)}
            </option>
          ))}
        </select>
        <p className={formStyles.hint}>
          How long Ollama keeps the model in memory after a request, so the next one starts
          without loading it.
        </p>
      </div>

      <p className={formStyles.hint}>
        Default: {current.default_model}, kept {keepAliveLabel(current.default_keep_alive)}.
        Context window: {current.num_ctx.toLocaleString('en-US')} tokens (set in .env).
        {listed && ` Size: ${gigabytes(listed.size)}.`}
      </p>

      <div className={styles.footer}>
        <span role="status" className={styles.saved}>
          {change.isPending ? 'Saving…' : change.isSuccess ? 'Saved.' : ''}
        </span>
        {canChange && !isDefault && (
          <button
            type="button"
            className={formStyles.secondary}
            disabled={change.isPending}
            onClick={() => save({ model: null, keep_alive: null })}
          >
            Reset to default
          </button>
        )}
      </div>
      {change.error && (
        <p className={formStyles.error} role="alert">
          Couldn't save: {change.error.message}
        </p>
      )}
    </fieldset>
  )
}
