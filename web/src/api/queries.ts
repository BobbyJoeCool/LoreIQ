// Shared, cached API data (TanStack Query). Every screen that shows campaigns reads
// the same cache, and a change (create, rename, delete) refreshes it everywhere.
import { QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createCampaign,
  deleteCampaign,
  getCampaign,
  listCampaigns,
  openCampaign,
  updateCampaign,
  type CampaignUpdate,
} from './client'

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      // A local server either answers or it's down: retrying only delays the
      // banner. The banner's Retry button tries again.
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
}

export const campaignKeys = {
  all: ['campaigns'] as const,
  one: (id: number) => ['campaigns', id] as const,
}

/** `fresh`: always refetch on mount, for screens that act on the order (the start page). */
export function useCampaigns({ fresh = false } = {}) {
  return useQuery({
    queryKey: campaignKeys.all,
    queryFn: listCampaigns,
    ...(fresh && { refetchOnMount: 'always' as const }),
  })
}

export function useCampaign(id: number) {
  return useQuery({ queryKey: campaignKeys.one(id), queryFn: () => getCampaign(id) })
}

/** After any change, refetch every campaign query (the list and single ones). */
function useInvalidateCampaigns() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: campaignKeys.all })
}

export function useCreateCampaign() {
  const invalidate = useInvalidateCampaigns()
  return useMutation({ mutationFn: createCampaign, onSuccess: invalidate })
}

export function useUpdateCampaign() {
  const invalidate = useInvalidateCampaigns()
  return useMutation({
    mutationFn: ({ id, ...body }: CampaignUpdate & { id: number }) => updateCampaign(id, body),
    onSuccess: invalidate,
  })
}

export function useDeleteCampaign() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: deleteCampaign,
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: campaignKeys.one(id) })
      return queryClient.invalidateQueries({ queryKey: campaignKeys.all })
    },
  })
}

/** Record that a campaign was opened, so LoreIQ starts there next time. */
export function useOpenCampaign() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: openCampaign,
    // Only the list's order changes; the campaign itself doesn't need refetching.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: campaignKeys.all, exact: true }),
  })
}
