// The root component: the query cache, the chat store and the router.
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { RouterProvider, type createBrowserRouter } from 'react-router'
import { ChatStore, ChatStoreContext } from './chat/chatStore'

type Props = { router: ReturnType<typeof createBrowserRouter>; queryClient: QueryClient }

/** The app with its providers. main.tsx gives it the browser's router; tests give
 *  it a memory router and a fresh cache. Conversations live above the router, so
 *  each campaign's chat survives navigating away (D34). */
export default function App({ router, queryClient }: Props) {
  const [chats] = useState(() => new ChatStore())
  return (
    <QueryClientProvider client={queryClient}>
      <ChatStoreContext.Provider value={chats}>
        <RouterProvider router={router} />
      </ChatStoreContext.Provider>
    </QueryClientProvider>
  )
}
