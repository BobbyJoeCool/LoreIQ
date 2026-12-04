// Render the whole app at a path, with a memory router and a fresh query cache.
import { render, screen } from '@testing-library/react'
import { createMemoryRouter } from 'react-router'
import App from '../App'
import { createQueryClient } from '../api/queries'
import { routes } from '../routes'

export function renderRoute(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  const queryClient = createQueryClient()
  render(<App router={router} queryClient={queryClient} />)
  return {
    router,
    queryClient,
    /** The current path, e.g. /campaigns/3/chat. */
    path: () => router.state.location.pathname,
    main: () => screen.getByRole('main'),
  }
}
