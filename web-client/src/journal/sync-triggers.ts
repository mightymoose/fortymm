import type { SignedRecord } from '../core/load-core.ts'
import { syncLock } from '../device/locks.ts'
import { append, type AppendResult } from './append.ts'
import { commit, type CommitResult, type Draft } from './commit.ts'
import { batchLimit, syncCycle, type PullResult, type SendResult, type SyncResult } from './sync.ts'

// When the sync loop runs (design 5, "The sync loop"; 5.4, the Web row): at start, after a record
// is saved, when the browser comes back online and when the tab becomes visible. Each asks for a
// run; a run is one or more sync cycles (sync.ts).
//
// - One run at a time per tab. A request while a run is going does not start another: it asks
//   the run to go round once more when it ends, so that pass reads the journal after whatever
//   prompted the request (a record saved during a cycle, say). A burst of requests during a run
//   gives one more pass, not one each.
// - A cycle that finds the sync lock held by another tab, worker or the service worker ("busy")
//   waits for the lock to come free, lets it go at once, and tries once more. If that try is busy
//   too, the context holding the lock took it after the first try, so after anything saved before
//   this request, and its cycle reads it. One retry is enough.
// - A run goes on to another cycle when the last one returned records to held, or after a full
//   batch with at least one record acknowledged:
//   - records returned to held (acknowledged before, held after; by the send's reply or by the
//     pull, counted together) came from a higher epoch, and must be sent again with it now, not at
//     the next trigger: a device with nothing to send that hears the epoch went up re-sends every
//     record in the same run, whatever its send did (nothing to send, a refusal, "retry later");
//   - after a full batch with a record acknowledged, more may be held, and the last cycle got
//     somewhere.
//   Anything else ends it: nothing to send, a batch that was not full, a failure, a reply from an
//   older epoch, and a full batch that was all "retry later", each with nothing returned. Records
//   are returned only by an epoch higher than the journal's, and the journal's never goes down,
//   so a server that keeps its epoch can return records once; one answering "retry later" or
//   failing cannot keep a run going.
// - And a run makes at most `cyclesPerRun` cycles. A server that raises its epoch in every reply or
//   every pull returns the records acknowledged before to held each time, so a run would go on for
//   ever. Past the limit, what is held waits for the next trigger.
//
// Not yet: retries with growing delays, the service worker's Background Sync, and taking the lock
// over from a frozen tab (until then, a frozen holder keeps this tab's run waiting).

// The most cycles one run makes: 5,000 records at the batch limit.
export const cyclesPerRun = 50

export type SyncRunsOptions = {
  // One cycle; syncCycle by default.
  cycle?: () => Promise<SyncResult>
  // Resolves once the sync lock has been held and let go; a queued request for it by default.
  waitForLock?: () => Promise<void>
  // The batch limit the cycle uses, to tell a full batch; batchLimit by default.
  limit?: number
  // Told each cycle's result, in order.
  onResult?: (result: SyncResult) => void
  // Told after each cycle that acknowledged at least one record.
  onAcknowledged?: () => void
  // Told true when a run starts and false when it ends, once each, for the top bar's sync
  // indicator. The run neither waits for it nor fails with it: what it returns is ignored, and
  // what it throws is dropped.
  onRunning?: (running: boolean) => void
}

export type SyncRuns = {
  // Asks for a run. Resolves when the run that will cover this request has ended. Never rejects.
  request: () => Promise<void>
}

export function createSyncRuns({
  cycle = () => syncCycle(),
  waitForLock = waitForSyncLock,
  limit = batchLimit,
  onResult,
  onAcknowledged,
  onRunning,
}: SyncRunsOptions = {}): SyncRuns {
  let running: Promise<void> | undefined
  let again = false

  function tell(isRunning: boolean) {
    try {
      onRunning?.(isRunning)
    } catch {
      // The indicator is only shown: a run goes on without it.
    }
  }

  async function pass(): Promise<void> {
    let retried = false
    for (let cycles = 0; cycles < cyclesPerRun; cycles++) {
      let result: SyncResult
      try {
        result = await cycle()
      } catch {
        return
      }
      onResult?.(result)
      if (result.sync === 'applied' && result.acknowledged > 0) onAcknowledged?.()
      if (result.sync === 'busy') {
        if (retried) return
        retried = true
        try {
          await waitForLock()
        } catch {
          return
        }
        continue
      }
      if (returned(result) > 0) continue
      if (result.sync !== 'applied' || result.sent < limit || result.acknowledged === 0) return
    }
  }

  async function run(): Promise<void> {
    tell(true)
    try {
      do {
        again = false
        await pass()
      } while (again)
    } finally {
      running = undefined
      tell(false)
    }
  }

  return {
    request() {
      if (running !== undefined) {
        again = true
        return running
      }
      running = run()
      return running
    },
  }
}

// How many records a cycle returned to held, by its send's reply and its pull together.
function returned(result: SendResult & { pull: PullResult }): number {
  const bySend = result.sync === 'applied' ? result.returned : 0
  const { pull } = result
  const byPull = pull.pull === 'first-epoch' || pull.pull === 'new-epoch' ? pull.returned : 0
  return bySend + byPull
}

// Holds the sync lock as soon as it is free, and lets it go at once.
async function waitForSyncLock(): Promise<void> {
  await navigator.locks.request(syncLock, async () => {})
}

// The browser's events that ask for a run: `online` on the window, and `visibilitychange` on the
// document when it has become visible. Returns a function that stops listening.
export type TriggerTargets = {
  window: EventTarget
  document: EventTarget & { readonly visibilityState: DocumentVisibilityState }
}

export function followSyncTriggers(
  runs: SyncRuns,
  targets: TriggerTargets = { window: globalThis.window, document: globalThis.document },
): () => void {
  const online = () => void runs.request()
  const visibility = () => {
    if (targets.document.visibilityState === 'visible') void runs.request()
  }
  targets.window.addEventListener('online', online)
  targets.document.addEventListener('visibilitychange', visibility)
  return () => {
    targets.window.removeEventListener('online', online)
    targets.document.removeEventListener('visibilitychange', visibility)
  }
}

// Saving, then asking for a run once a record is new in the journal. Features save through these;
// append.ts and commit.ts alone never start a cycle. `run` resolves when that run has ended, for
// callers that wait for it; the save is done when the result is.
export type Saved<T> = { result: T; run: Promise<void> }

export async function appendAndSync(runs: SyncRuns, record: SignedRecord): Promise<Saved<AppendResult>> {
  return saved(runs, await append(record))
}

export async function commitAndSync(runs: SyncRuns, draft: Draft): Promise<Saved<CommitResult>> {
  return saved(runs, await commit(draft))
}

function saved<T extends AppendResult | CommitResult>(runs: SyncRuns, result: T): Saved<T> {
  const run = result.ok && result.outcome === 'saved' ? runs.request() : Promise.resolve()
  return { result, run }
}
