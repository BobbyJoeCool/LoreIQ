// Turns saved Live cards into what LiveCard shows.
import type { LiveCard as SavedCard } from '../api/client'
import { turnSources } from '../chat/chatState'
import type { CardView } from './LiveCard'

/** A saved card as LiveCard shows it. */
export const viewOf = (card: SavedCard): CardView => ({
  button: card.button,
  input: card.input,
  reply: card.reply,
  stopped: card.state === 'stopped',
  sources: turnSources(card.sources),
})
