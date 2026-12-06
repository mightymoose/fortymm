import { loadCore, type Core, type RecordKind, type SignedRecord } from '../core/load-core.ts'
import { appendLock } from '../device/locks.ts'
import { deviceEnvironment } from '../device/environment.ts'
import { hex } from '../lib/hex.ts'
import { openJournal, orderIndex, recordsStore, type StoredEntry } from './journal-database.ts'

// Saving one signed record in the journal (design 5.3, `commit` and `intake`; 5.4, the Web row).
// A record this device just signed and a record taken in from elsewhere are saved the same way:
//
// 1. inside the append lock, so one context at a time appends, however many tabs, workers and the
//    service worker are open;
// 2. the record is checked by the core exactly as the server's intake checks it, in this build's
//    environment. A record that fails is not stored: for a record this device signed, that is the
//    self-check of design 4.5;
// 3. one IndexedDB transaction, with strict durability where the browser offers it, adds the record
//    as held at the end of the journal, only if its id is absent. A record the journal already
//    holds is left exactly as it is: not added twice, not moved, and never turned from
//    acknowledged back to held (requirements/tla/README.md, finding 4);
// 4. success is reported only once that transaction has completed: the record is on disk.
//
// `append` is the only thing the app calls. The trace replay (append.trace.test.ts) drives it
// through its `pause` points, to crash a context between the steps.

export type AppendOutcome =
  // The record was not in the journal, and now is, as held.
  | 'saved'
  // The journal already held the record; its entry is unchanged.
  | 'already-held'

// Why a record was not saved. None of them leaves anything stored.
// - refused: the core's check failed; `failure` says why.
// - no-environment: this build has no environment number (src/device/environment-number.ts).
// - core-unavailable: the core's wasm failed to load.
// - locks-unavailable: no Web Locks, so appends could not be kept one at a time.
// - storage-unavailable: no IndexedDB, it refused to open, or the lock request was refused.
// - storage-full: the browser refused the write for lack of space.
// - write-failed: the write's transaction failed or was aborted for any other reason.
export type AppendFailure =
  | { ok: false; reason: 'refused'; failure: string }
  | {
      ok: false
      reason:
        | 'no-environment'
        | 'core-unavailable'
        | 'locks-unavailable'
        | 'storage-unavailable'
        | 'storage-full'
        | 'write-failed'
    }

// `id` is the record id in lower-case hex.
export type AppendResult = { ok: true; outcome: AppendOutcome; id: string } | AppendFailure

// A record that passed the check, ready to be written: everything of its entry but its place.
export type CheckedRecord = {
  id: string
  body: Uint8Array
  signature: Uint8Array
  kind: RecordKind
}

// Saves `record` in the journal. Never throws.
//
// `pause` is for the trace replay only (append.trace.test.ts); the app passes none. It is awaited
// inside the lock at each point a crash can fall between: once the lock is held, once the record
// is checked, and once the write has completed but before the caller is told. If it rejects, the
// save stops there, as a context that died would, and is not reported saved.
export async function append(record: SignedRecord, pause?: Pause): Promise<AppendResult> {
  const environment = deviceEnvironment()
  if (environment === undefined) return { ok: false, reason: 'no-environment' }
  if (globalThis.indexedDB === undefined) return { ok: false, reason: 'storage-unavailable' }
  if (globalThis.navigator?.locks === undefined) return { ok: false, reason: 'locks-unavailable' }

  let core: Core
  try {
    core = await loadCore()
  } catch {
    return { ok: false, reason: 'core-unavailable' }
  }
  try {
    return await navigator.locks.request(appendLock, () =>
      appendInsideLock(core, record, environment, pause),
    )
  } catch {
    // The lock request itself was refused, or a pause stopped the save.
    return { ok: false, reason: 'storage-unavailable' }
  }
}

// The points of a save that `pause` is given.
export type SaveStep = 'locked' | 'checked' | 'written'
export type Pause = (step: SaveStep) => Promise<void>

// Steps 2 to 4, for a caller that holds the append lock. Throws only what `pause` throws.
export async function appendInsideLock(
  core: Core,
  record: SignedRecord,
  environment: number,
  pause?: Pause,
): Promise<AppendResult> {
  await pause?.('locked')
  const checked = checkForJournal(core, record, environment)
  if (!checked.ok) return checked
  await pause?.('checked')

  let database: IDBDatabase
  try {
    database = await openJournal()
  } catch {
    return { ok: false, reason: 'storage-unavailable' }
  }
  let outcome: AppendOutcome
  try {
    outcome = await writeEntry(database, checked.record)
  } catch (error) {
    const full = error instanceof DOMException && error.name === 'QuotaExceededError'
    return { ok: false, reason: full ? 'storage-full' : 'write-failed' }
  } finally {
    database.close()
  }
  await pause?.('written')
  return { ok: true, outcome, id: checked.record.id }
}

// Step 2: the core's check of `record` in `environment`, with no players known. Never throws.
export function checkForJournal(
  core: Core,
  record: SignedRecord,
  environment: number,
): { ok: true; record: CheckedRecord } | { ok: false; reason: 'refused'; failure: string } {
  let report
  try {
    report = core.check_record(record.body, record.signature, environment, [])
  } catch (error) {
    // Input of the wrong form, such as a signature that is not 64 bytes.
    return { ok: false, reason: 'refused', failure: String(error) }
  }
  if (report.check.check !== 'passed') {
    return { ok: false, reason: 'refused', failure: report.failure ?? report.check.check }
  }
  return {
    ok: true,
    record: {
      id: hex(report.id),
      body: record.body,
      signature: record.signature,
      kind: report.check.kind,
    },
  }
}

// Step 3: adds `record` as held at the end of the journal if its id is absent, and leaves the
// journal as it is if not. Resolves once the transaction has completed, so the record is on disk;
// rejects with the transaction's error if it fails or is aborted, and then nothing was written.
export function writeEntry(database: IDBDatabase, record: CheckedRecord): Promise<AppendOutcome> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(recordsStore, 'readwrite', { durability: 'strict' })
    const store = transaction.objectStore(recordsStore)
    let outcome: AppendOutcome = 'already-held'
    const kept = store.getKey(record.id)
    kept.onsuccess = () => {
      if (kept.result !== undefined) return
      const last = store.index(orderIndex).openCursor(null, 'prev')
      last.onsuccess = () => {
        const order = last.result === null ? 1 : (last.result.value as StoredEntry).order + 1
        const entry: StoredEntry = { ...record, order, state: { state: 'held' } }
        // `add`, not `put`: should anything ever let a second write of this id through, it fails
        // rather than replacing the entry.
        store.add(entry)
        outcome = 'saved'
      }
    }
    transaction.oncomplete = () => resolve(outcome)
    // Only on abort: a failed request reaches the transaction's error event first, while its
    // `error` is still null, and the transaction then aborts with the request's error (a full
    // disk included).
    transaction.onabort = () => reject(transaction.error)
  })
}
