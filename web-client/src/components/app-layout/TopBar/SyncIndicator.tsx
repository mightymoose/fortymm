import { useSyncExternalStore } from 'react'
import { Icon } from '../../../design-system/Icon.tsx'
import { syncActivity } from '../../../device/sync-activity.ts'
import { useDelayedPresence } from '../../../lib/useDelayedPresence.ts'

// The sync indicator, in the top bar just before the user menu: Lucide's refresh-cw, turning
// (still for people who ask for reduced motion), while the device is syncing
// (device/sync-activity.ts).
// It shows only once a sync has gone on for 200ms and then stays at least 1s, so it never flickers.
//
// It is quiet: a small icon in fg-3, not a button, opening nothing. It is an image named "Syncing",
// so a screen reader finds it moving through the bar, but it is no live region: nothing is
// announced when a sync starts or ends.
export function SyncIndicator() {
  const syncing = useSyncExternalStore(syncActivity.subscribe, syncActivity.isSyncing)
  const shown = useDelayedPresence(syncing)
  if (!shown) return null
  return (
    <span className="top-bar__sync">
      <Icon name="refresh-cw" label="Syncing" spin />
    </span>
  )
}
