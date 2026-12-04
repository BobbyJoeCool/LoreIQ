import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { RouterProvider, type createBrowserRouter } from 'react-router'

type Props = { router: ReturnType<typeof createBrowserRouter>; queryClient: QueryClient }

/** The app with its providers. main.tsx gives it the browser's router; tests give
 *  it a memory router and a fresh cache. */
export default function App({ router, queryClient }: Props) {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}
