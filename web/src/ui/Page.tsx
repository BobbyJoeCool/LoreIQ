import type { ReactNode } from 'react'
import styles from './Page.module.css'

export function Page({ children }: { children: ReactNode }) {
  return (
    <div className={styles.page}>
      <div className={styles.inner}>{children}</div>
    </div>
  )
}

export function Loading({ what }: { what: string }) {
  return (
    <Page>
      <p className={styles.muted} role="status">
        Loading {what}…
      </p>
    </Page>
  )
}
