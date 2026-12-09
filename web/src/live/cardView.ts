// Turns saved Live cards into what LiveCard shows.
import type { LiveCard as SavedCard } from '../api/client'
import type { TurnSources } from '../chat/chatState'
import type { CardView } from './LiveCard'

/** A saved card's sources, as the chat's Sources shows them. */
const sourcesOf = (card: SavedCard): TurnSources => ({
  entries: card.sources.entries,
  searchNote: card.sources.search_note ?? null,
})

/** A saved card as LiveCard shows it. */
export const viewOf = (card: SavedCard): CardView => ({
  button: card.button,
  input: card.input,
  reply: card.reply,
  stopped: card.state === 'stopped',
  sources: sourcesOf(card),
})
