import { QueryClient } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { deviceSync, onRecordsAcknowledged } from './device/device-sync.ts'
import { land } from './device/land.ts'
import { followSyncTriggers } from './journal/sync-triggers.ts'
import { followBrowserOnline } from './lib/follow-browser-online.ts'
import './index.css'
import { createAppRouter } from './router.ts'

// Dev server only: mock the api endpoints the api doesn't serve yet (src/mocks/dev-handlers.ts) and
// pass every other request to it. `import.meta.env.DEV` is false in a build, so the build has
// none of this, and msw's Vite plugin then leaves its worker script out too (see vite.config.ts).
if (import.meta.env.DEV) {
  const { network } = await import('virtual:msw')
  const { devHandlers } = await import('./mocks/dev-handlers.ts')
  network.configure({ handlers: devHandlers, onUnhandledFrame: 'bypass' })
  await network.enable()
  // Temporary, until the journal saves matches on this phone (src/mocks/dev-local-matches.ts).
  const { seedLocalMatches } = await import('./mocks/dev-local-matches.ts')
  void seedLocalMatches()
  // Temporary, until the sync indicator ships: `?syncing` shows it (src/mocks/dev-syncing.ts).
  const { showDevSyncing } = await import('./mocks/dev-syncing.ts')
  showDevSyncing()
}

followBrowserOnline()

const queryClient = new QueryClient()
const router = createAppRouter({ queryClient })

// A sync run when the browser comes back online and when the tab becomes visible
// (journal/sync-triggers.ts). Once the server has acknowledged a record, the players list may have
// changed (this device's own player arrives with its hello), so it is fetched again if it is on
// screen, and counts as stale otherwise.
followSyncTriggers(deviceSync)
onRecordsAcknowledged(() => void queryClient.invalidateQueries({ queryKey: ['players'] }))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App router={router} queryClient={queryClient} />
  </StrictMode>,
)

// In the background, after the render has been asked for: the device's key and its hello,
// persistent storage, and the sync run at start.
void land()
