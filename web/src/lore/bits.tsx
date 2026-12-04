import styles from './bits.module.css'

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
