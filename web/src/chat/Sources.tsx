// Under a reply: the campaign notes it was given ("Used: Borin Ironhand,
// Brinemoor"), each a link to the entry, and a toggle listing why each was
// picked (D47). The line is what the DM reads at a glance; the reasons are how
// retrieval gets tuned when an answer misses.
import { Fragment } from 'react'
import { Link } from 'react-router'
import type { Source, SourceReason } from '../api/client'
import { lorePath } from '../lore/useLoreCampaign'
import type { TurnSources } from './chatState'
import styles from './Sources.module.css'

const SHOWN = 5

function reasonText(reason: SourceReason): string {
  switch (reason.kind) {
    case 'named':
      return 'named in your message'
    case 'keyword':
      return 'keyword match'
    case 'meaning':
      return 'close in meaning'
    case 'linked':
      return `linked from ${reason.via}`
  }
}

export function Sources({ campaignId, sources }: { campaignId: number; sources: TurnSources }) {
  const { entries, searchNote } = sources
  if (entries.length === 0) {
    return <p className={styles.sources}>No campaign notes used</p>
  }
  const more = entries.length - SHOWN
  const link = (entry: Source) => (
    <Link to={lorePath(campaignId, String(entry.id))}>{entry.name}</Link>
  )
  return (
    <div className={styles.sources}>
      <p className={styles.used}>
        Used:{' '}
        {entries.slice(0, SHOWN).map((entry, index) => (
          <Fragment key={entry.id}>
            {index > 0 && ', '}
            {link(entry)}
          </Fragment>
        ))}
        {more > 0 && ` +${more} more`}
      </p>
      <details className={styles.details}>
        <summary>Why these notes</summary>
        <ul>
          {entries.map((entry) => (
            <li key={entry.id}>
              {link(entry)}: {entry.reasons.map(reasonText).join(', ')}{' '}
              <span className={styles.score}>({entry.score.toFixed(3)})</span>
            </li>
          ))}
        </ul>
        {searchNote && <p>Searched by names and keywords only: {searchNote}</p>}
      </details>
    </div>
  )
}
