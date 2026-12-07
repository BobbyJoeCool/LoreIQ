// The route table. Every path here survives a reload: the server sends
// index.html for any app path.
import { Navigate, type RouteObject } from 'react-router'
import { CampaignLayout } from './campaigns/CampaignLayout'
import { CampaignList } from './campaigns/CampaignList'
import { Home } from './campaigns/Home'
import { ChatScreen } from './chat/ChatScreen'
import { HistoryChat } from './history/HistoryChat'
import { HistoryList } from './history/HistoryList'
import { LiveDayView } from './history/LiveDayView'
import { AppLayout } from './layout/AppLayout'
import { LiveScreen } from './live/LiveScreen'
import { SettingsScreen } from './settings/SettingsScreen'
import { EditLoreEntry, NewLoreEntry } from './lore/LoreEditor'
import { LoreEntryView } from './lore/LoreEntryView'
import { LoreList } from './lore/LoreList'
import { NotFound, RouteError } from './ui/NotFound'

export const routes: RouteObject[] = [
  {
    element: <AppLayout />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Home /> },
      { path: 'campaigns', element: <CampaignList /> },
      {
        path: 'campaigns/:campaignId',
        element: <CampaignLayout />,
        children: [
          { index: true, element: <Navigate to="chat" replace /> },
          { path: 'chat', element: <ChatScreen /> },
          { path: 'history', element: <HistoryList /> },
          { path: 'history/:conversationId', element: <HistoryChat /> },
          { path: 'history/live/:dayId', element: <LiveDayView /> },
          { path: 'live', element: <LiveScreen /> },
          { path: 'lore', element: <LoreList /> },
          { path: 'lore/new', element: <NewLoreEntry /> },
          { path: 'lore/:entryId', element: <LoreEntryView /> },
          { path: 'lore/:entryId/edit', element: <EditLoreEntry /> },
        ],
      },
      { path: 'settings', element: <SettingsScreen /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]
