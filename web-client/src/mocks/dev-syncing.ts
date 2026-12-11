import { syncActivity } from '../device/sync-activity.ts'

// Temporary: a way to see the top bar's sync indicator without a real sync. Remove before the
// indicator ships, with sync-activity.ts's setPretend.
//
// Dev server only (main.tsx loads it under import.meta.env.DEV, so a build has none of it). Open
// any page with `?syncing` in its address and the indicator shows, after its usual 200ms, until
// the page is loaded again without it. It only sets what the indicator shows: no sync run reads
// it, and nothing is posted, locked or waited on because of it.
export function showDevSyncing() {
  if (new URLSearchParams(window.location.search).has('syncing')) syncActivity.setPretend(true)
}
