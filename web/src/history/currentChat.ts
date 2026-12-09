// Which saved chat is the current one, as History marks it.
import { useSyncExternalStore } from 'react'
import type { ConversationSummary } from '../api/client'
import { conversationKey, useChatStore, type ChatCampaign } from '../chat/chatStore'

/** The chat the Chat screen continues: the one it has open, once it has loaded
 *  (after New chat, none until the first reply is saved); before that, the one
 *  with the newest message, which the Chat screen will pick up (D119, D125). */
export function useCurrentChatId(
  campaign: ChatCampaign,
  chats: ConversationSummary[] | undefined,
): number | null {
  const store = useChatStore()
  const key = conversationKey(campaign)
  const state = useSyncExternalStore(store.subscribe, () => store.get(key))
  if (state.loaded) return state.conversationId
  return chats?.[0]?.id ?? null
}
