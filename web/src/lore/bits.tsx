// Small pieces the lore screens share: badges and the tag list.
import styles from './bits.module.css'

/** Marks an entry kept from the players (DM only). */
export function DmOnlyBadge() {
  return <span className={styles.badge}>DM only</span>
}

/** A hand-written entry whose name a vault note also has (D65). */
export function AlsoInVaultBadge() {
  return (
    <span className={styles.note} title="A note in the campaign's Obsidian vault has this name too">
      Also in the vault
    </span>
  )
}

/** An entry's tags as chips, or nothing when it has none. */
export function TagList({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null
  return (
    <ul className={styles.tags} aria-label="Tags">
      {tags.map((tag) => (
        <li key={tag} className={styles.tag}>
          {tag}
        </li>
      ))}
    </ul>
  )
}
