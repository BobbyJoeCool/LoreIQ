// The muted tag on a chat held in the Obsidian plugin, in the History list and on the chat's page.
import styles from './History.module.css'

/** "Obsidian", as a small muted badge. */
export function ObsidianBadge() {
  return (
    <span className={styles.obsidian} title="Started in the Obsidian plugin">
      Obsidian
    </span>
  )
}
