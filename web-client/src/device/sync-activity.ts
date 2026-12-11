import { hex } from '../lib/hex.ts'
import { syncLock } from './locks.ts'

// Whether the device is syncing, for the top bar's sync indicator (TopBar/SyncIndicator.tsx): true
// while this page's sync run is going (device-sync.ts tells it, through createSyncRuns'
// onRunning), and while a run in another tab of this device is going.
//
// How other tabs learn of a run, with no polling:
// - while a run goes, its page holds a Web Lock of the run's own, `fortymm-sync-run:<random>`, and
//   once it holds it, says so on a BroadcastChannel ("started", with the lock's name). When the run
//   ends, it lets the lock go and says "ended";
// - a page that hears "started" asks for that lock and waits. It gets it when the run has ended,
//   even if the page running it was closed or crashed and never said "ended"; it lets it go at
//   once. A page opened during another's run finds its lock with navigator.locks.query().
//
// None of this can hold up a sync: it is only for showing.
// - A run tells this through onRunning, which createSyncRuns calls and never awaits, dropping what
//   it throws. setRunning only starts things and returns: the run's own lock is asked for and not
//   waited for, and the run's cycles go on whether it is granted, pending or refused.
// - Its lock names are its own: they are never the sync lock (locks.ts), and each is asked for by
//   one run of one page, which already holds it, and by pages waiting for that run to end. Nothing
//   here ever asks for the sync lock, so no cycle waits, or finds it busy, because of this.
// - A missing or failing BroadcastChannel or Web Locks, and every call to them, is caught and
//   dropped: other tabs' runs are then not shown, or (without the lock) not cleared if their page
//   dies. This page's own run is shown either way.
//
// The service worker's runs, once it has Background Sync, can say the same on the channel.

// The channel's name, and the prefix of every run's lock.
export const syncActivityChannel = 'fortymm-sync-activity'
export const runLockPrefix = 'fortymm-sync-run:'

// What a page says on the channel.
type Said = { syncing: boolean; lock: string }

// The parts of BroadcastChannel and LockManager this uses, so tests can give their own.
export type ActivityChannel = {
  postMessage: (message: Said) => void
  addEventListener: (type: 'message', listener: (event: { data: unknown }) => void) => void
}
export type ActivityLocks = Pick<LockManager, 'request' | 'query'>

export type SyncActivityOptions = {
  // Opens the channel; a BroadcastChannel by default. Called at most once, when first needed.
  openChannel?: () => ActivityChannel
  // The device's Web Locks; navigator.locks by default.
  locks?: ActivityLocks
}

export type SyncActivity = {
  // Whether this page's run is going.
  setRunning: (running: boolean) => void
  // Temporary, for the dev server only (src/mocks/dev-syncing.ts): shows the indicator without a
  // real sync. It changes nothing a sync does. Remove with dev-syncing.ts.
  setPretend: (pretend: boolean) => void
  isSyncing: () => boolean
  // Calls `listener` whenever isSyncing may have changed. Returns a function that stops calling it.
  // The first subscriber starts listening for other tabs' runs.
  subscribe: (listener: () => void) => () => void
}

export function createSyncActivity({
  openChannel = () => new BroadcastChannel(syncActivityChannel),
  locks = globalThis.navigator?.locks,
}: SyncActivityOptions = {}): SyncActivity {
  let running = false
  let pretend = false
  // This page's run, while it goes: its lock's name, and what lets the lock go.
  let ownRun: { lock: string; end: () => void } | undefined
  // The locks of other pages' runs that are going.
  const others = new Set<string>()
  const listeners = new Set<() => void>()
  let listening = false

  // undefined until first opened; null if it could not be.
  let channel: ActivityChannel | null | undefined
  function theChannel(): ActivityChannel | null {
    if (channel === undefined) {
      try {
        channel = openChannel()
      } catch {
        channel = null
      }
    }
    return channel
  }

  function say(said: Said) {
    try {
      theChannel()?.postMessage(said)
    } catch {
      // Other tabs miss it: they wait on the run's lock instead, or show nothing.
    }
  }

  function changed() {
    for (const listener of listeners) listener()
  }

  function startOwnRun() {
    const lock = runLockPrefix + newId()
    let over = false
    let end!: () => void
    const ended = new Promise<void>((resolve) => {
      end = () => {
        over = true
        resolve()
      }
    })
    // "started" once the lock is held, so a page that hears it never gets the lock first. If
    // there is no lock to hold, said at once: other pages then rely on "ended".
    const started = () => {
      if (!over) say({ syncing: true, lock })
    }
    try {
      locks!
        .request(lock, () => {
          started()
          return ended
        })
        .catch(started)
    } catch {
      started()
    }
    ownRun = { lock, end }
  }

  function endOwnRun() {
    if (ownRun === undefined) return
    ownRun.end()
    say({ syncing: false, lock: ownRun.lock })
    ownRun = undefined
  }

  // Another page's run, by its lock: shown until it says it ended or its lock comes free.
  function follow(lock: string) {
    if (others.has(lock) || lock === ownRun?.lock) return
    others.add(lock)
    changed()
    try {
      locks!.request(lock, () => {}).then(() => forget(lock), () => {})
    } catch {
      // No lock to wait on: "ended" clears it.
    }
  }

  function forget(lock: string) {
    if (others.delete(lock)) changed()
  }

  function listen() {
    if (listening) return
    listening = true
    try {
      theChannel()?.addEventListener('message', ({ data }) => {
        if (!isSaid(data)) return
        if (data.syncing) follow(data.lock)
        else forget(data.lock)
      })
    } catch {
      // Other tabs' runs are not shown.
    }
    try {
      locks!.query().then(
        ({ held = [] }) => {
          for (const { name } of held) if (name !== undefined && isRunLock(name)) follow(name)
        },
        () => {},
      )
    } catch {
      // Runs already going elsewhere are shown once they say so, or not at all.
    }
  }

  return {
    setRunning(value) {
      if (value === running) return
      running = value
      try {
        if (value) startOwnRun()
        else endOwnRun()
      } catch {
        // Other tabs miss this run; this page still shows it.
      }
      changed()
    },
    setPretend(value) {
      pretend = value
      changed()
    },
    isSyncing: () => running || pretend || others.size > 0,
    subscribe(listener) {
      listeners.add(listener)
      listen()
      return () => listeners.delete(listener)
    },
  }
}

// A run's lock: never the sync lock, whatever another page says.
function isRunLock(name: string): boolean {
  return name.startsWith(runLockPrefix) && name !== syncLock
}

function isSaid(data: unknown): data is Said {
  if (typeof data !== 'object' || data === null) return false
  const { syncing, lock } = data as Record<string, unknown>
  return typeof syncing === 'boolean' && typeof lock === 'string' && isRunLock(lock)
}

// 128 random bits as hex. getRandomValues, unlike randomUUID, needs no secure context.
function newId(): string {
  return hex(globalThis.crypto.getRandomValues(new Uint8Array(16)))
}

// The page's one.
export const syncActivity = createSyncActivity()
