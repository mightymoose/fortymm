import { createSyncRuns } from '../journal/sync-triggers.ts'
import { syncActivity } from './sync-activity.ts'

// The page's one set of sync runs (journal/sync-triggers.ts): land.ts asks for a run at start,
// main.tsx follows the browser's online and visible events, and features save through
// appendAndSync and commitAndSync with it.
//
// Each cycle sets a User Timing mark, syncMark, with its SyncResult as the detail, so tests (and
// the performance panel) can see every cycle; the first of a page load is the one at start. Each
// run tells sync-activity.ts when it starts and ends, for the top bar's sync indicator.
export const syncMark = 'fortymm:sync'

const acknowledgedListeners = new Set<() => void>()

export const deviceSync = createSyncRuns({
  onResult: (result) => {
    performance.mark(syncMark, { detail: result })
  },
  onAcknowledged: () => {
    for (const listener of acknowledgedListeners) listener()
  },
  onRunning: (running) => syncActivity.setRunning(running),
})

// Calls `listener` after each cycle that acknowledged at least one record, so views that come
// from the server (the players list) can fetch again. Returns a function that stops calling it.
export function onRecordsAcknowledged(listener: () => void): () => void {
  acknowledgedListeners.add(listener)
  return () => acknowledgedListeners.delete(listener)
}
