export const historyPath = (campaignId: number, conversationId?: number) =>
  `/campaigns/${campaignId}/history${conversationId === undefined ? '' : `/${conversationId}`}`
