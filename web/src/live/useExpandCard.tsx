// Expand: a card's option opens in the Prep chat as a new conversation, starting
// with the card's request and reply, with "Tell me more about option N." ready to
// send. If the chat already has turns, a dialog asks first.
import { useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import type { Campaign } from '../api/client'
import { useQuickButtons } from '../api/queries'
import formStyles from '../campaigns/CampaignForm.module.css'
import { conversationKey, useChatStore } from '../chat/chatStore'
import { Dialog } from '../ui/Dialog'
import type { CardView } from './LiveCard'
import { requestText } from './options'

export function useExpandCard(campaign: Campaign) {
  const navigate = useNavigate()
  const chats = useChatStore()
  const buttons = useQuickButtons()
  const [expanding, setExpanding] = useState<{ card: CardView; option: number } | null>(null)
  const chatKey = conversationKey(campaign)
  const chatHasTurns = useSyncExternalStore(
    chats.subscribe,
    () => chats.get(chatKey).turns.length > 0,
  )

  function expand(card: CardView, option: number) {
    const quickButton = buttons.data?.find((button) => button.id === card.button)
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

  const dialog = expanding && (
    <Dialog title="Start a new conversation?" onClose={() => setExpanding(null)}>
      <div className={formStyles.form}>
        <p>Expanding this option starts a new chat conversation. The current one will be cleared.</p>
        <div className={formStyles.actions}>
          <button type="button" className={formStyles.secondary} onClick={() => setExpanding(null)}>
            Cancel
          </button>
          <button type="button" onClick={() => expand(expanding.card, expanding.option)}>
            Start new conversation
          </button>
        </div>
      </div>
    </Dialog>
  )

  return { askExpand, dialog }
}
