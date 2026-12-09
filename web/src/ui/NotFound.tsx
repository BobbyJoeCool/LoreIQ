// The pages for an unknown address and for a screen that crashed.
import { Link, useRouteError } from 'react-router'
import { Page } from './Page'
import styles from './Page.module.css'

/** The page for an address the app doesn't have, with a link to the start page. */
export function NotFound() {
  return (
    <Page>
      <h2 className={styles.heading}>Page not found</h2>
      <p>
        There's nothing at this address. <Link to="/">Go to LoreIQ's start page</Link>.
      </p>
    </Page>
  )
}

/** Shown if a screen crashes, in place of React Router's developer page. */
export function RouteError() {
  const error = useRouteError()
  const message = error instanceof Error ? error.message : null
  return (
    <Page>
      <h2 className={styles.heading}>Something went wrong</h2>
      {message && <p className={styles.muted}>{message}</p>}
      <p>
        <a href="/">Reload LoreIQ</a>
      </p>
    </Page>
  )
}
