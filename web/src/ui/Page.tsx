// The page frame every screen sits in, and its loading message.
import type { ReactNode } from 'react'
import styles from './Page.module.css'

/** A screen's centered column. */
export function Page({ children }: { children: ReactNode }) {
  return (
    <div className={styles.page}>
      <div className={styles.inner}>{children}</div>
    </div>
  )
}

/** A page that says what is loading, for a screen waiting on its data. */
export function Loading({ what }: { what: string }) {
  return (
    <Page>
      <p className={styles.muted} role="status">
        Loading {what}…
      </p>
    </Page>
  )
}
