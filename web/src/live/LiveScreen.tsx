// Live mode: the quick buttons, an optional one-line context for the next tap,
// and the campaign's feed of results (D52, D91). Laid out for a phone behind the
// DM screen (D105-D108): the feed reads like a chat, newest at the bottom, with
// the buttons under it in thumb reach, or in a column on the left when there's
// room for two.
import { useQueryClient } from '@tanstack/react-query'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { Link, useOutletContext } from 'react-router'
import { ApiError, warmModel, type Campaign } from '../api/client'
import { campaignKeys, useClearLiveCards, useLiveCards, useQuickButtons } from '../api/queries'
import { useStatus } from '../chat/useStatus'
import { Dialog } from '../ui/Dialog'
import formStyles from '../campaigns/CampaignForm.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import { StartOllama } from '../ui/StartOllama'
import { viewOf } from './cardView'
import { LiveCard } from './LiveCard'
import { buttonTitle } from './options'
import styles from './LiveScreen.module.css'
import { useExpandCard } from './useExpandCard'
import { useQuickReply } from './useQuickReply'
import { useWakeLock, wakeLockNote } from './useWakeLock'

export const MAX_CONTEXT_LENGTH = 200


// How close to the bottom (px) still counts as reading the newest card, so the
// feed follows a reply as it streams in.
const PINNED_SLACK = 48


/**
 * The Live tab: the feed of cards (newest at the bottom), the quick buttons with their context, and
 * the problem box. Loads the Live model on arrival and keeps the screen on.
 */
export function LiveScreen() {
  const campaign = useOutletContext<Campaign>()
  const queryClient = useQueryClient()
  const status = useStatus()
  const buttons = useQuickButtons()
  const feed = useLiveCards(campaign.id)
  const clear = useClearLiveCards(campaign.id)
  const [context, setContext] = useState('')
  const [clearing, setClearing] = useState(false)
  const [warmProblem, setWarmProblem] = useState<string | null>(null)
  const contextId = useId()
  const wakeLock = useWakeLock()
  const feedRef = useRef<HTMLElement>(null)
  // Following the newest card at the bottom, unless the DM has scrolled up to
  // read an older one.
  const pinned = useRef(true)
  // The distance from the bottom to keep while older cards load in above.
  const keepFromBottom = useRef<number | null>(null)

  /** After a failed tap: check the status again, and reload the campaign in case it was deleted elsewhere. */
  const onFailure = useCallback(() => {
    void status.refresh()
    void queryClient.invalidateQueries({ queryKey: campaignKeys.one(campaign.id) })
  }, [status, queryClient, campaign.id])
  const quick = useQuickReply(campaign.id, { onFailure })
  const expandCard = useExpandCard(campaign)

  // Load the Live model as the screen opens, so the first tap doesn't wait for it
  // (D101). A missing model is worth saying now, before the DM taps; anything
  // else (Ollama down, say) the first tap reports in full.
  useEffect(() => {
    let current = true
    warmModel('live').catch((error: unknown) => {
      if (current && error instanceof ApiError && error.code === 'model_not_found') {
        setWarmProblem(error.message)
      }
    })
    return () => {
      current = false
    }
  }, [])

  /** The quick button with this id. */
  const find = (id: string) => buttons.data?.find((button) => button.id === id)

  /** Tap a button with the typed context, follow the feed to the new card, and clear the context. */
  function tap(button: string, input: string) {
    pinned.current = true
    void quick.tap(button, input.trim())
    setContext('')
  }

  // The API pages newest first; the feed shows oldest first, newest at the bottom.
  const cards = (feed.data?.pages.flatMap((page) => page.cards) ?? []).toReversed()
  const pages = feed.data?.pages.length ?? 0

  useLayoutEffect(() => {
    const element = feedRef.current
    if (!element) return
    if (keepFromBottom.current !== null) {
      element.scrollTop = element.scrollHeight - keepFromBottom.current
      if (!feed.isFetchingNextPage) keepFromBottom.current = null
    } else if (pinned.current) {
      element.scrollTop = element.scrollHeight
    }
  }, [cards.length, pages, quick.card?.reply, feed.isFetchingNextPage, feed.isPending])

  // Turning the phone, or the keyboard opening, resizes the feed: stay on the
  // newest card if the DM was reading it.
  useEffect(() => {
    const element = feedRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (pinned.current && keepFromBottom.current === null) {
        element.scrollTop = element.scrollHeight
      }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  /** Load older cards, keeping the feed where it is on screen. */
  function showOlder() {
    const element = feedRef.current
    if (element) keepFromBottom.current = element.scrollHeight - element.scrollTop
    void feed.fetchNextPage()
  }

  /** Follow new cards only while the feed is scrolled to the bottom. */
  function onScroll() {
    const element = feedRef.current
    if (!element || keepFromBottom.current !== null) return
    pinned.current =
      element.scrollHeight - element.scrollTop - element.clientHeight <= PINNED_SLACK
  }

  const note = wakeLockNote(wakeLock)
  const quickButtons = buttons.data ?? []

  return (
    <div className={styles.screen}>
      <section
        ref={feedRef}
        className={styles.feed}
        aria-label="Live feed"
        aria-live="polite"
        onScroll={onScroll}
      >
        {(feed.hasNextPage || cards.length > 0) && (
          <div className={styles.feedActions}>
            {feed.hasNextPage && (
              <button type="button" disabled={feed.isFetchingNextPage} onClick={showOlder}>
                {feed.isFetchingNextPage ? 'Loading…' : 'Show older'}
              </button>
            )}
            {cards.length > 0 && (
              <button type="button" data-danger onClick={() => setClearing(true)}>
                Clear feed
              </button>
            )}
          </div>
        )}
        {feed.error ? (
          <QueryProblem
            error={feed.error}
            retrying={feed.isFetching}
            onRetry={() => void feed.refetch()}
          />
        ) : feed.isPending ? (
          <p className={styles.empty}>Loading the feed…</p>
        ) : cards.length === 0 && !quick.card ? (
          <p className={styles.empty}>
            Tap a button for three quick ideas. They stay here until you clear the feed.
          </p>
        ) : (
          cards.map((saved) => {
            const card = viewOf(saved)
            return (
              <LiveCard
                key={saved.id}
                campaignId={campaign.id}
                card={card}
                quickButton={find(saved.button)}
                busy={quick.busy}
                onAgain={() => tap(saved.button, saved.input)}
                onExpand={(option) => expandCard.askExpand(card, option)}
              />
            )
          })
        )}
        {quick.card && (
          <LiveCard
            campaignId={campaign.id}
            card={{ ...quick.card }}
            quickButton={find(quick.card.button)}
            streaming={quick.streaming}
          />
        )}
      </section>

      {(quick.problem || warmProblem) && (
        <div className={styles.problem} role="alert">
          <p>{quick.problem?.message ?? warmProblem}</p>
          {(quick.problem?.code === 'model_not_found' || (!quick.problem && warmProblem)) && (
            <Link to="/settings">Open Settings</Link>
          )}
          {quick.problem?.code === 'ollama_unavailable' && (
            <StartOllama onStarted={quick.clearProblem} />
          )}
          <button
            type="button"
            onClick={() => {
              quick.clearProblem()
              setWarmProblem(null)
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      <form
        className={styles.controls}
        onSubmit={(event: FormEvent) => event.preventDefault()}
        aria-label="Quick buttons"
      >
        <div className={styles.context}>
          <label htmlFor={contextId}>
            Context <span className={styles.optional}>(optional, for the next tap)</span>
          </label>
          <input
            id={contextId}
            value={context}
            maxLength={MAX_CONTEXT_LENGTH}
            placeholder={'e.g. "in Brinemoor" or "a dwarf"'}
            onChange={(event) => setContext(event.target.value)}
          />
        </div>
        <div className={styles.buttons}>
          {quickButtons.map((button, index) => (
            <button
              key={button.id}
              type="button"
              className={styles.quick}
              // An odd last button takes the whole row, so the grid has no gap.
              data-wide={
                index === quickButtons.length - 1 && quickButtons.length % 2 === 1 || undefined
              }
              disabled={quick.busy}
              onClick={() => tap(button.id, context)}
            >
              {buttonTitle(button.id, button)}
            </button>
          ))}
          {quick.streaming && (
            <button type="button" className={styles.stop} onClick={quick.stop}>
              Stop
            </button>
          )}
        </div>
        {buttons.error && (
          <QueryProblem
            error={buttons.error}
            retrying={buttons.isFetching}
            onRetry={() => void buttons.refetch()}
          />
        )}
        {/* With the buttons, so it never scrolls out of sight with the feed. */}
        {note && <p className={styles.note}>{note}</p>}
      </form>

      {clearing && (
        <Dialog title="Clear the Live feed" onClose={() => setClearing(false)}>
          <div className={formStyles.form}>
            <p>Clear every card from the Live screen? They stay in History, where you can still read them.</p>
            {clear.error && (
              <p className={formStyles.error} role="alert">
                Couldn't clear the feed: {clear.error.message}
              </p>
            )}
            <div className={formStyles.actions}>
              <button
                type="button"
                className={formStyles.secondary}
                onClick={() => setClearing(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                data-danger
                disabled={clear.isPending}
                onClick={() => clear.mutate(undefined, { onSuccess: () => setClearing(false) })}
              >
                {clear.isPending ? 'Clearing…' : 'Clear feed'}
              </button>
            </div>
          </div>
        </Dialog>
      )}

      {expandCard.dialog}
    </div>
  )
}
