// /campaigns/:id/lore/new and /campaigns/:id/lore/:entryId/edit
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router'
import { hasCode, type LoreTypeName } from '../api/client'
import { useCreateLore, useLoreEntry, useLoreTypes, useTags, useUpdateLore } from '../api/queries'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { parseId } from '../ui/parseId'
import { QueryProblem } from '../ui/QueryProblem'
import { EntryNotFound } from './EntryNotFound'
import { LoreForm } from './LoreForm'
import { formFromEntry, newForm } from './formState'
import { lorePath, useLoreCampaign } from './useLoreCampaign'

/** The names of the campaign's tags, to suggest in the form. */
function useTagNames(campaignId: number) {
  return useTags(campaignId).data?.map((tag) => tag.name) ?? []
}

/**
 * The New entry page: a blank form (of the type the list was filtered to), which creates the entry
 * and opens it.
 */
export function NewLoreEntry() {
  const campaign = useLoreCampaign()
  const types = useLoreTypes()
  const tags = useTagNames(campaign.id)
  const create = useCreateLore(campaign.id)
  const navigate = useNavigate()
  const [params] = useSearchParams()

  if (!types.data) {
    if (types.isError) {
      return (
        <Page>
          <QueryProblem error={types.error} retrying={types.isFetching} onRetry={() => void types.refetch()} />
        </Page>
      )
    }
    return <Loading what="the editor" />
  }
  // From here a failed refresh of the types leaves the form, and its draft, alone.
  const asked = params.get('type')
  const type = types.data.some((item) => item.type === asked) ? (asked as LoreTypeName) : 'npc'
  return (
    <Page>
      <h2 className={pageStyles.heading}>New lore entry</h2>
      <LoreForm
        initial={newForm(types.data, type)}
        types={types.data}
        tagSuggestions={tags}
        submitLabel="Create entry"
        save={create.mutateAsync}
        // Replace: Back from the new entry returns to the list, not an empty form.
        onSaved={(entry) => navigate(lorePath(campaign.id, String(entry.id)), { replace: true })}
        onCancel={() => navigate(lorePath(campaign.id))}
      />
    </Page>
  )
}

/** The Edit page for the entry in the URL. */
export function EditLoreEntry() {
  const campaign = useLoreCampaign()
  const entryId = parseId(useParams().entryId)
  if (entryId === null) return <EntryNotFound campaignId={campaign.id} />
  return <EditExisting key={entryId} campaignId={campaign.id} entryId={entryId} />
}

/**
 * The form for a saved entry, which saves it and goes back to its page. A vault entry goes back to
 * its page, since it's edited in Obsidian.
 */
function EditExisting({ campaignId, entryId }: { campaignId: number; entryId: number }) {
  const types = useLoreTypes()
  const entry = useLoreEntry(campaignId, entryId)
  const tags = useTagNames(campaignId)
  const update = useUpdateLore(campaignId, entryId)
  const navigate = useNavigate()
  const view = lorePath(campaignId, String(entryId))

  // Once the entry has loaded, the form holds the draft: a later refresh that fails
  // (server down, or the entry deleted elsewhere) must not unmount it. Saving says
  // what went wrong, and the draft stays on screen to copy.
  // A vault entry is edited in Obsidian; its page says so and links there.
  if (entry.data?.source === 'vault') return <Navigate to={view} replace />
  if (types.data && entry.data) {
    return (
      <Page>
        <h2 className={pageStyles.heading}>Edit {entry.data.name}</h2>
        <LoreForm
          initial={formFromEntry(entry.data)}
          types={types.data}
          tagSuggestions={tags}
          submitLabel="Save"
          save={update.mutateAsync}
          onSaved={() => navigate(view, { replace: true })}
          onCancel={() => navigate(view)}
        />
      </Page>
    )
  }
  if (types.isPending || entry.isPending) return <Loading what="the entry" />
  if (hasCode(entry.error, 'lore_entry_not_found')) return <EntryNotFound campaignId={campaignId} />
  if (types.isError || entry.isError) {
    const failed = types.isError ? types : entry
    return (
      <Page>
        <QueryProblem error={failed.error} retrying={failed.isFetching} onRetry={() => void failed.refetch()} />
      </Page>
    )
  }
  return <Loading what="the entry" />
}
