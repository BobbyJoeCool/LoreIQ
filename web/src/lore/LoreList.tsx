// /campaigns/:id/lore: the campaign's vault, then search, filter by type and tag,
// and entries grouped by type.
// The filters live in the URL, so Back and reload keep them.
import { useEffect, useId, useRef } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { LoreEntrySummary, LoreFilters, LoreTypeName } from '../api/client'
import { useLoreList, useLoreTypes, useTags } from '../api/queries'
import { Loading, Page } from '../ui/Page'
import pageStyles from '../ui/Page.module.css'
import { QueryProblem } from '../ui/QueryProblem'
import { AlsoInVaultBadge, DmOnlyBadge, TagList } from './bits'
import styles from './LoreList.module.css'
import { lorePath, useLoreCampaign } from './useLoreCampaign'
import { VaultPanel } from './VaultPanel'

/**
 * The Lore tab: the entries, filtered by type, tag and search (kept in the URL), with New entry and
 * the vault panel.
 */
export function LoreList() {
  const campaign = useLoreCampaign()
  const [params, setParams] = useSearchParams()
  const types = useLoreTypes()
  const tags = useTags(campaign.id)
  const filters: LoreFilters = {
    type: (params.get('type') as LoreTypeName | null) ?? undefined,
    tag: params.get('tag') ?? undefined,
    q: params.get('q') ?? undefined,
  }
  const entries = useLoreList(campaign.id, filters)
  const searchId = useId()
  const tagId = useId()

  // React Router hands a setParams updater the params of the last render, and a
  // navigation re-renders later, so two quick changes would lose the first. Each
  // change builds on the last one asked for until the URL catches up.
  const requested = useRef<URLSearchParams | null>(null)
  useEffect(() => {
    requested.current = null
  }, [params])
  /**
   * Set or clear one filter in the URL, keeping the others (including ones set a moment ago and not
   * yet in the URL).
   */
  const setFilter = (key: keyof LoreFilters, value: string | undefined) => {
    const next = new URLSearchParams(requested.current ?? params)
    if (value) next.set(key, value)
    else next.delete(key)
    requested.current = next
    setParams(next, { replace: true })
  }
  const filtering = Boolean(filters.type || filters.tag || filters.q?.trim())
  const newEntry = lorePath(campaign.id, filters.type ? `new?type=${filters.type}` : 'new')

  if (types.isPending || entries.isPending) return <Loading what="lore" />
  if (types.isError || entries.isError) {
    /** Load the types and the entries again. */
    const retry = () => void Promise.all([types.refetch(), entries.refetch()])
    return (
      <Page>
        <QueryProblem
          error={types.error ?? entries.error}
          retrying={types.isFetching || entries.isFetching}
          onRetry={retry}
        />
      </Page>
    )
  }

  if (!filtering && entries.data.length === 0 && !entries.isPlaceholderData) {
    return (
      <Page>
        <h2 className={pageStyles.heading}>Lore</h2>
        <VaultPanel campaignId={campaign.id} />
        <div className={styles.empty}>
          <p>
            Add the NPCs, places and factions of your world: who they are, what they want, what
            the party knows. Your Co-DM will draw on them when it answers. Notes from an Obsidian
            vault show up here too.
          </p>
          <Link to={newEntry} className={styles.button}>
            New entry
          </Link>
        </div>
      </Page>
    )
  }

  const groups = types.data
    .map((type) => ({ type, entries: entries.data.filter((entry) => entry.type === type.type) }))
    .filter((group) => group.entries.length > 0)

  return (
    <Page>
      <div className={styles.top}>
        <h2 className={pageStyles.heading}>Lore</h2>
        <Link to={newEntry} className={styles.button}>
          New entry
        </Link>
      </div>

      <VaultPanel campaignId={campaign.id} />

      <div className={styles.filters}>
        <label htmlFor={searchId} className="visually-hidden">
          Search lore
        </label>
        <input
          id={searchId}
          type="search"
          placeholder="Search names and aliases"
          value={filters.q ?? ''}
          maxLength={200}
          onChange={(event) => setFilter('q', event.target.value)}
        />
        <div className={styles.chips} role="group" aria-label="Type">
          <button type="button" aria-pressed={!filters.type} onClick={() => setFilter('type', undefined)}>
            All
          </button>
          {types.data.map((type) => (
            <button
              key={type.type}
              type="button"
              aria-pressed={filters.type === type.type}
              onClick={() => setFilter('type', type.type)}
            >
              {type.label}
            </button>
          ))}
        </div>
        {(tags.data?.length ?? 0) > 0 && (
          <div className={styles.tagFilter}>
            <label htmlFor={tagId}>Tag</label>
            <select
              id={tagId}
              value={filters.tag ?? ''}
              onChange={(event) => setFilter('tag', event.target.value || undefined)}
            >
              <option value="">All tags</option>
              {tags.data?.map((tag) => (
                <option key={tag.name} value={tag.name}>
                  {tag.name} ({tag.count})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {groups.length === 0 ? (
        <div className={styles.none}>
          <p>No entries match.</p>
          <button
            type="button"
            onClick={() => {
              requested.current = new URLSearchParams()
              setParams({}, { replace: true })
            }}
          >
            Clear filters
          </button>
        </div>
      ) : (
        groups.map((group) => (
          <section key={group.type.type} aria-label={group.type.label} className={styles.group}>
            <h3 className={styles.groupHeading}>
              {group.type.label} <span className={styles.count}>{group.entries.length}</span>
            </h3>
            <ul className={styles.list}>
              {group.entries.map((entry) => (
                <EntryRow key={entry.id} campaignId={campaign.id} entry={entry} />
              ))}
            </ul>
          </section>
        ))
      )}
    </Page>
  )
}

/** An entry in the list: its name (a link), badges, aliases, type and tags. */
function EntryRow({ campaignId, entry }: { campaignId: number; entry: LoreEntrySummary }) {
  return (
    <li className={styles.item}>
      <div className={styles.nameLine}>
        <Link to={lorePath(campaignId, String(entry.id))} className={styles.name}>
          {entry.name}
        </Link>
        {entry.dm_only && <DmOnlyBadge />}
        {entry.also_in_vault && <AlsoInVaultBadge />}
      </div>
      {entry.aliases.length > 0 && (
        <p className={styles.aliases}>Also known as {entry.aliases.join(', ')}</p>
      )}
      {entry.text_match ? (
        <p className={styles.snippet}>
          <span className="visually-hidden">Found in the text: </span>
          {entry.text_match.map((part, index) =>
            part.hit ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
          )}
        </p>
      ) : (
        entry.excerpt && <p className={styles.excerpt}>{entry.excerpt}</p>
      )}
      <TagList tags={entry.tags} />
    </li>
  )
}
