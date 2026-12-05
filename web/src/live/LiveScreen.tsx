// Live mode: the quick buttons, an optional one-line context for the next tap,
// and the campaign's feed of results, newest first (D52, D91).
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useState, useSyncExternalStore, type FormEvent } from 'react'
import { Link, useNavigate, useOutletContext } from 'react-router'
import { ApiError, warmModel, type Campaign, type LiveCard as SavedCard } from '../api/client'
import { campaignKeys, useClearLiveCards, useLiveCards, useQuickButtons } from '../api/queries'
import type { TurnSources } from '../chat/chatState'
import { conversationKey, useChatStore } from '../chat/chatStore'
import { useStatus } from '../chat/useStatus'
import { Dialog } from '../ui/Dialog'
import formStyles from '../campaigns/CampaignForm.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import { LiveCard, type CardView } from './LiveCard'
import { buttonTitle, requestText } from './options'
import styles from './LiveScreen.module.css'
import { useQuickReply } from './useQuickReply'

export const MAX_CONTEXT_LENGTH = 200

const sourcesOf = (card: SavedCard): TurnSources => ({
  entries: card.sources.entries,
  searchNote: card.sources.search_note ?? null,
})

const viewOf = (card: SavedCard): CardView => ({
  button: card.button,
  input: card.input,
  reply: card.reply,
  stopped: card.state === 'stopped',
  sources: sourcesOf(card),
})

export function LiveScreen() {
  const campaign = useOutletContext<Campaign>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const chats = useChatStore()
  const status = useStatus()
  const buttons = useQuickButtons()
  const feed = useLiveCards(campaign.id)
  const clear = useClearLiveCards(campaign.id)
  const [context, setContext] = useState('')
  const [clearing, setClearing] = useState(false)
  const [expanding, setExpanding] = useState<{ card: CardView; option: number } | null>(null)
  const [warmProblem, setWarmProblem] = useState<string | null>(null)
  const contextId = useId()
  const chatKey = conversationKey(campaign)
  const chatHasTurns = useSyncExternalStore(
    chats.subscribe,
    () => chats.get(chatKey).turns.length > 0,
  )

  const onFailure = useCallback(() => {
    void status.refresh()
    void queryClient.invalidateQueries({ queryKey: campaignKeys.one(campaign.id) })
  }, [status, queryClient, campaign.id])
  const quick = useQuickReply(campaign.id, { onFailure })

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

  const find = (id: string) => buttons.data?.find((button) => button.id === id)

  function tap(button: string, input: string) {
    void quick.tap(button, input.trim())
    setContext('')
  }

  function expand(card: CardView, option: number) {
    const quickButton = find(card.button)
    chats.dispatch(chatKey, {
      type: 'seed',
      turns: [
        { id: chats.nextId(), role: 'user', content: requestText(card, quickButton), state: 'done' },
        {
          id: chats.nextId(),
          role: 'assistant',
          content: card.reply,
          state: 'done',
          ...(card.sources && { sources: card.sources }),
        },
      ],
      draft: `Tell me more about option ${option}.`,
    })
    setExpanding(null)
    navigate(`/campaigns/${campaign.id}/chat`)
  }

  function askExpand(card: CardView, option: number) {
    if (chatHasTurns) setExpanding({ card, option })
    else expand(card, option)
  }

  const cards = feed.data?.pages.flatMap((page) => page.cards) ?? []

  return (
    <div className={styles.screen}>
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
          {buttons.data?.map((button) => (
            <button
              key={button.id}
              type="button"
              className={styles.quick}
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
      </form>

      {(quick.problem || warmProblem) && (
        <div className={styles.problem} role="alert">
          <p>{quick.problem?.message ?? warmProblem}</p>
          {(quick.problem?.code === 'model_not_found' || (!quick.problem && warmProblem)) && (
            <Link to="/settings">Open Settings</Link>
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

      <section className={styles.feed} aria-label="Live feed" aria-live="polite">
        {quick.card && (
          <LiveCard
            campaignId={campaign.id}
            card={{ ...quick.card }}
            quickButton={find(quick.card.button)}
            streaming={quick.streaming}
          />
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
                onExpand={(option) => askExpand(card, option)}
              />
            )
          })
        )}
        <div className={styles.feedActions}>
          {feed.hasNextPage && (
            <button
              type="button"
              disabled={feed.isFetchingNextPage}
              onClick={() => void feed.fetchNextPage()}
            >
              {feed.isFetchingNextPage ? 'Loading…' : 'Show older'}
            </button>
          )}
          {cards.length > 0 && (
            <button type="button" data-danger onClick={() => setClearing(true)}>
              Clear feed
            </button>
          )}
        </div>
      </section>

      {clearing && (
        <Dialog title="Clear the Live feed" onClose={() => setClearing(false)}>
          <div className={formStyles.form}>
            <p>Delete every card in this campaign's Live feed? This can't be undone.</p>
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

      {expanding && (
        <Dialog title="Start a new conversation?" onClose={() => setExpanding(null)}>
          <div className={formStyles.form}>
            <p>Expanding this option starts a new chat conversation. The current one will be cleared.</p>
            <div className={formStyles.actions}>
              <button
                type="button"
                className={formStyles.secondary}
                onClick={() => setExpanding(null)}
              >
                Cancel
              </button>
              <button type="button" onClick={() => expand(expanding.card, expanding.option)}>
                Start new conversation
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
