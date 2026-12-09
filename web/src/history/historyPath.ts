// Paths to the History screens.
/** The path to the History list, or to one saved chat. */
export const historyPath = (campaignId: number, conversationId?: number) =>
  `/campaigns/${campaignId}/history${conversationId === undefined ? '' : `/${conversationId}`}`

/** The path to a day of Live play in History. */
export const liveDayPath = (campaignId: number, dayId: number) =>
  `/campaigns/${campaignId}/history/live/${dayId}`
