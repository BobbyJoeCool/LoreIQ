// /settings: who answers in each mode, its model and how long it stays loaded (D89), HailIQ's
// choices (#131), Ollama's Start and Stop (D152–D154), and phone access (D55). A change saves at once; the server answers with the whole new state,
// memory check included. Only the Mac running LoreIQ may change them: a paired
// phone sees them read-only (D72, D113).
import { useId, useState } from 'react'
import type {
  Device,
  HailIQSettings,
  Mode,
  ModeChange,
  ModelInfo,
  ModelSettings,
  ModeSettings,
} from '../api/client'
import { useChangeModelSettings, useDevice, useHailIQ, useModelSettings } from '../api/queries'
import formStyles from '../campaigns/CampaignForm.module.css'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import { gigabytes, keepAliveLabel, memoryText, modelLabel } from './format'
import { ConfirmHailIQ, HailIQSection } from './HailIQSection'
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

/** The Settings tab: the models for Live and Prep, HailIQ, Ollama, and phone access. */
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
        <>
          <Models
            settings={settings.data}
            device={device}
            retrying={settings.isFetching}
            onRetry={() => void settings.refetch()}
          />
          <HailIQSection settings={settings.data.hailiq} device={device} />
        </>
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
        Each mode has its own Ollama model, and can use HailIQ instead. A change applies to the next
        request.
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
          hailiq={settings.hailiq}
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
  hailiq: HailIQSettings
  ollamaOk: boolean
  canChange: boolean
}

/**
 * One mode's card: who answers, its HailIQ alias, model and keep-alive (changeable on the Mac), and
 * a Saved note or error beside it. Picking HailIQ asks for confirmation the first time.
 */
function ModeCard({
  mode,
  title,
  blurb,
  current,
  models,
  keepAlives,
  hailiq,
  ollamaOk,
  canChange,
}: ModeCardProps) {
  // One per card, so "Saved" and any error show beside the mode they're about.
  const change = useChangeModelSettings()
  const [confirming, setConfirming] = useState(false)
  const providerId = useId()
  const modelId = useId()
  const keepAliveId = useId()
  const listed = models.find((model) => sameModel(model.name, current.model))
  const onHailIQ = current.provider === 'hailiq'
  const isDefault =
    !onHailIQ &&
    current.alias === current.default_alias &&
    sameModel(current.model, current.default_model) &&
    current.keep_alive === current.default_keep_alive

  /** Save a change to this mode's settings. */
  const save = (fields: Partial<ModeChange>) => change.mutate({ mode, change: fields })

  /** Switch who answers, asking first if HailIQ has never been confirmed. */
  function pickProvider(provider: ModeSettings['provider']) {
    if (provider === 'hailiq' && !hailiq.confirmed) {
      change.reset() // so the dialog doesn't open on an earlier error
      setConfirming(true)
    } else {
      save({ provider })
    }
  }

  return (
    <fieldset className={styles.card}>
      <legend className={styles.legend}>{title}</legend>
      <p className={formStyles.hint}>{blurb}</p>

      <div className={formStyles.field}>
        <label htmlFor={providerId}>Answered by</label>
        <select
          id={providerId}
          value={current.provider}
          disabled={!canChange || change.isPending}
          onChange={(event) => pickProvider(event.target.value as ModeSettings['provider'])}
        >
          <option value="ollama">Ollama, on this computer</option>
          <option value="hailiq" disabled={!hailiq.ready}>
            {hailiq.ready ? 'HailIQ, over the internet' : 'HailIQ (not set up, see below)'}
          </option>
        </select>
        {onHailIQ && (
          <p className={formStyles.hint}>
            If HailIQ can't answer, Ollama does, with the model below.
          </p>
        )}
      </div>

      {onHailIQ && (
        <AliasField
          alias={current.alias}
          disabled={!canChange || change.isPending}
          onPick={(alias) => save({ alias })}
        />
      )}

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
            "{current.model}" isn't installed, so{' '}
            {onHailIQ ? "Ollama can't step in for HailIQ" : `${title} can't answer`}. Pick an
            installed model, or run <code>ollama pull {current.model}</code>.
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
        Default: Ollama with {current.default_model}, kept {keepAliveLabel(current.default_keep_alive)}.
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
            onClick={() => save({ model: null, keep_alive: null, provider: null, alias: null })}
          >
            Reset to default
          </button>
        )}
      </div>
      {change.error && !confirming && (
        <p className={formStyles.error} role="alert">
          Couldn't save: {change.error.message}
        </p>
      )}
      {confirming && (
        <ConfirmHailIQ
          settings={hailiq}
          saving={change.isPending}
          error={change.error}
          onConfirm={() =>
            change.mutate(
              { mode, change: { provider: 'hailiq', confirm_hailiq: true } },
              { onSuccess: () => setConfirming(false) },
            )
          }
          onCancel={() => setConfirming(false)}
        />
      )}
    </fieldset>
  )
}

/**
 * The HailIQ alias a mode asks for. The list comes from HailIQ, so it's fixed while HailIQ
 * doesn't answer.
 *
 * @param props.alias - The alias in use.
 * @param props.disabled - Whether it can't be changed now.
 * @param props.onPick - Saves another alias.
 * @returns The field.
 */
function AliasField({
  alias,
  disabled,
  onPick,
}: {
  alias: string
  disabled: boolean
  onPick: (alias: string) => void
}) {
  const id = useId()
  const state = useHailIQ(true).data
  const listed = state?.state === 'ok'
  const aliases = state?.aliases ?? []
  // Only a list HailIQ sent can say an alias is gone.
  const missing = listed && !aliases.includes(alias)

  return (
    <div className={formStyles.field}>
      <label htmlFor={id}>HailIQ alias</label>
      <select
        id={id}
        value={alias}
        disabled={disabled || !listed}
        onChange={(event) => onPick(event.target.value)}
      >
        {!aliases.includes(alias) && (
          <option value={alias}>
            {alias}
            {missing ? ' (not in HailIQ)' : ''}
          </option>
        )}
        {aliases.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      {missing ? (
        <p className={formStyles.error} role="alert">
          HailIQ has no alias "{alias}", so Ollama answers instead. Pick another.
        </p>
      ) : (
        <p className={formStyles.hint}>HailIQ's name for a group of models that suit one job.</p>
      )}
    </div>
  )
}
