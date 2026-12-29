// Under a reply: who wrote it (AnsweredBy), then the campaign notes it was given ("Used: Borin Ironhand,
// Brinemoor"), each a link to the entry, and a toggle listing why each was
// picked (D47). The line is what the DM reads at a glance; the reasons are how
// retrieval gets tuned when an answer misses.
import { Fragment } from 'react'
import { Link } from 'react-router'
import type { Source, SourceReason } from '../api/client'
import { lorePath } from '../lore/useLoreCampaign'
import { AnsweredBy } from './AnsweredBy'
import type { TurnSources } from './chatState'
import styles from './Sources.module.css'

const SHOWN = 5

/** The note shown when meaning search was left out, with why. */
const searchedWithout = (note: string) => `Searched by names and keywords only: ${note}`

/** Why an entry was picked, in words, for Why these notes. */
function reasonText(reason: SourceReason): string {
  switch (reason.kind) {
    case 'open':
      return 'the note open in Obsidian'
    case 'named':
      return 'named in your message'
    case 'keyword':
      return 'keyword match'
    case 'meaning':
      return 'close in meaning'
    case 'linked':
      return `linked from ${reason.via}`
    case 'recap':
      return 'a session recap'
  }
}

/**
 * Under a reply: who wrote it, then Used: (the notes it was given, each a link to its entry) and Why these notes, or
 * that no notes were used.
 */
export function Sources({ campaignId, sources }: { campaignId: number; sources: TurnSources }) {
  const { entries, searchNote, answer } = sources
  if (entries.length === 0) {
    // With the reason when meaning search was down: "none relevant" and "couldn't
    // search properly" look the same otherwise.
    return (
      <div className={styles.sources}>
        <AnsweredBy answer={answer} />
        <p className={styles.used}>No campaign notes used</p>
        {searchNote && <p className={styles.used}>{searchedWithout(searchNote)}</p>}
      </div>
    )
  }
  const more = entries.length - SHOWN
  /** A link to the entry's page. */
  const link = (entry: Source) => (
    <Link to={lorePath(campaignId, String(entry.id))}>{entry.name}</Link>
  )
  return (
    <div className={styles.sources}>
      <AnsweredBy answer={answer} />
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
        {searchNote && <p>{searchedWithout(searchNote)}</p>}
      </details>
    </div>
  )
}
