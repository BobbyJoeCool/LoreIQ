// One quick-button reply in the Live feed: what was asked, the three options
// (each expandable into the Prep chat), the lore it used, and "Again".
import type { QuickButton } from '../api/client'
import type { TurnSources } from '../chat/chatState'
import { Sources } from '../chat/Sources'
import { MarkdownView } from '../ui/MarkdownView'
import styles from './LiveCard.module.css'
import { buttonTitle, parseOptions } from './options'

export type CardView = {
  button: string
  input: string
  reply: string
  stopped: boolean
  sources: TurnSources | null
}

type Props = {
  campaignId: number
  card: CardView
  /** The pack's button, or undefined when the pack no longer has it. */
  quickButton: QuickButton | undefined
  streaming?: boolean
  /** Actions; left out while the card is still streaming. */
  onAgain?: () => void
  onExpand?: (option: number) => void
  busy?: boolean
}

/**
 * A card in the Live feed: the button and its context, the numbered options (each with Expand), the
 * sources, and Again.
 */
export function LiveCard({
  campaignId,
  card,
  quickButton,
  streaming,
  onAgain,
  onExpand,
  busy,
}: Props) {
  const { intro, options } = parseOptions(card.reply)
  const title = buttonTitle(card.button, quickButton)
  return (
    <article className={styles.card} aria-busy={streaming || undefined} aria-label={title}>
      <header className={styles.header}>
        <h3 className={styles.title}>{title}</h3>
        {card.input && <span className={styles.input}>“{card.input}”</span>}
        {card.stopped && <span className={styles.stopped}>Stopped</span>}
      </header>
      {options.length === 0 ? (
        card.reply ? (
          <MarkdownView text={card.reply} />
        ) : (
          <p className={styles.waiting}>{streaming ? 'Thinking…' : 'No reply'}</p>
        )
      ) : (
        <>
          {intro && <MarkdownView text={intro} />}
          <ol className={styles.options}>
            {options.map((option, index) => (
              <li key={index} className={styles.option}>
                <div className={styles.row}>
                  <MarkdownView text={option} />
                  {onExpand && (
                    <button
                      type="button"
                      className={styles.expand}
                      disabled={busy}
                      aria-label={`Expand option ${index + 1} in the chat`}
                      onClick={() => onExpand(index + 1)}
                    >
                      Expand
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
      <footer className={styles.footer}>
        {card.sources && <Sources campaignId={campaignId} sources={card.sources} />}
        {onAgain && quickButton && (
          <button type="button" className={styles.again} disabled={busy} onClick={onAgain}>
            Again
          </button>
        )}
      </footer>
    </article>
  )
}
