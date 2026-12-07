export const historyPath = (campaignId: number, conversationId?: number) =>
  `/campaigns/${campaignId}/history${conversationId === undefined ? '' : `/${conversationId}`}`

export const liveDayPath = (campaignId: number, dayId: number) =>
  `/campaigns/${campaignId}/history/live/${dayId}`
