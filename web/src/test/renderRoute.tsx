// Render the whole app at a path, with a memory router and a fresh query cache.
import { render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { createMemoryRouter } from 'react-router'
import App from '../App'
import { createQueryClient } from '../api/queries'
import { routes } from '../routes'

/** `strict`: wrap the app in StrictMode as main.tsx does, which runs every
 *  effect twice on mount, to catch effects that aren't safe to replay. */
export function renderRoute(path: string, { strict = false } = {}) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  const queryClient = createQueryClient()
  const app = <App router={router} queryClient={queryClient} />
  render(strict ? <StrictMode>{app}</StrictMode> : app)
  return {
    router,
    queryClient,
    /** The current path, e.g. /campaigns/3/chat. */
    path: () => router.state.location.pathname,
    main: () => screen.getByRole('main'),
  }
}
