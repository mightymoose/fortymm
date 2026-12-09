import { z } from 'zod'
import {
  postParcels,
  pull,
  type DamagedParcelDocument,
  type ParcelsDocument,
  type ParcelTooLargeDocument,
  type PullDocument,
  type WrongEnvironmentDocument,
} from '../api/generated.ts'
import { loadCore, type Core, type JournalEntry, type ReplyItem } from '../core/load-core.ts'
import { deviceEnvironment } from '../device/environment.ts'
import { syncLock } from '../device/locks.ts'
import { fromHex, hex } from '../lib/hex.ts'
import {
  epochKey,
  metaStore,
  openJournal,
  orderIndex,
  readEntriesAndEpoch,
  recordsStore,
  unusableKey,
  type StoredEntry,
} from './journal-database.ts'

// One sync cycle (design 5, "The sync loop"; 5.4, the Web row): a send, against
// POST /api/v1/parcels, then a pull, against GET /api/v1/pull.
//
// 1. the sync lock, only if it is free; if another tab, worker or the service worker holds it,
//    this cycle does nothing and says so (J2);
// 2. the journal's entries and its epoch, read in one transaction, and the core's next_batch: at
//    most `limit` held records, in journal order, temporary scores last (J7). None held: nothing
//    is posted, and the cycle goes on to the pull;
// 3. the core packs them into a parcel, posted with the epoch the journal has heard as `?epoch=`,
//    or with none if it has never heard one (never 0: the server's epochs start at 1). The post
//    gives up after a fixed time;
// 4. the reply is checked: it must name exactly the records sent, each once, in any order (the
//    design gives answers by record id). Anything else (no reply, a status the api does not give,
//    a body that does not parse, other records named) changes nothing, and every record stays held;
// 5. one IndexedDB transaction reads the journal again, runs the core's apply_reply on it with the
//    reply, and writes the changed states, the epoch and the list of records whose answer could
//    not be used. A reply from a lower epoch than the journal's changes nothing (apply_reply's own
//    rule);
// 6. the pull asks the server what it knows; for now only its epoch. The device sends nothing, not
//    even its epoch: it compares on its own side. The pull is skipped when the server did not
//    answer the post (unreachable, timed out), when the journal could not be read, and when the
//    cycle was stopped. It still runs after a post the api refused (400, 413, 421) or answered
//    strangely, so a journal stuck on one bad record still hears a restore;
// 7. one IndexedDB transaction reads the journal again and runs the core's see_epoch on it with the
//    server's epoch: a higher one (or the first one heard) returns every record to held and drops
//    its answers, so the next cycle sends them all again with the new epoch; an equal or lower one
//    changes nothing. The states and the epoch are written together. Only then is the lock let go.
//
// The pull's reply is read tolerantly: members the api adds later (records the device should
// have, the stamp, a position) are ignored, so an app cached before they exist still hears the
// epoch. The parcel's replies are read strictly.
//
// Not yet built: retries, backoff and other triggers, the service worker's Background Sync, taking
// the lock over from a frozen tab, the rest of the pull (records, open requests, the stamp, the
// position), cancel and export.
//
// Cancel will need the journal to write down that a record has left the device before a cycle
// sends it (design 5.3, `cancel`). This cycle writes no such mark. That is safe only while the
// device cannot sign anything cancellable: today it signs only hellos, which can never be
// cancelled. The mark must land in or before the first slice that lets this device sign a request
// or a signature on a grant, written here before the post.

// The most records one cycle sends (design 5, "Backlogs").
export const batchLimit = 100

// How long a post, or a pull, may take before the cycle gives up on it. Fixed for now: once the
// cycle retries, this must grow, so that a cycle never gives up just before a slow server answers
// and sends the same parcel again for ever (requirements/tla/README.md, finding 3).
export const postTimeout = 60_000

// The points of a cycle that `pause` is given: once the lock is held; once the parcel is packed,
// before it is posted; once the reply has been checked, before it is applied; once the send is
// over and its effects written, before the pull (only when the pull runs); and once the pull's
// reply has been checked, before it is applied.
export type SyncStep = 'locked' | 'batched' | 'replied' | 'sent' | 'pulled'
export type SyncPause = (step: SyncStep) => Promise<void>

export type SyncOptions = {
  // At most this many records a cycle; batchLimit by default.
  limit?: number
  // Milliseconds before the post, and then the pull, is given up; postTimeout by default.
  timeout?: number
  // For tests only; the app passes none. Awaited at each step. If it rejects, the cycle stops
  // there, as a context that died would.
  pause?: SyncPause
}

// Why a send changed nothing. Every record stays held, and the epoch and the list stay as they
// were.
// - damaged-parcel (400), parcel-too-large (413), wrong-environment (421): the api's answers to a
//   parcel it would not take, each with the body the api gives with that status;
// - unreachable: the post failed before any reply, as offline;
// - timed-out: no reply within the timeout;
// - unexpected-status: a status the api does not give (its own failures included);
// - malformed-reply: a body that does not parse as the api's document for its status;
// - reply-names-other-records: a reply that does not name exactly the records sent, each once;
// - no-environment, core-unavailable, locks-unavailable, storage-unavailable: the cycle could not
//   start; pack-failed: the core would not pack the records; write-failed: the transaction that
//   applies the reply failed or was aborted, so nothing of it was written;
// - interrupted: a test's pause stopped it.
export type PlainSyncFailure =
  | 'damaged-parcel'
  | 'unreachable'
  | 'timed-out'
  | 'malformed-reply'
  | 'reply-names-other-records'
  | 'no-environment'
  | 'core-unavailable'
  | 'locks-unavailable'
  | 'storage-unavailable'
  | 'pack-failed'
  | 'write-failed'
  | 'interrupted'
export type SyncFailure =
  | { sync: 'failed'; reason: 'wrong-environment'; parcelEnvironment: number; serverEnvironment: number }
  | { sync: 'failed'; reason: 'parcel-too-large'; maxBytes: number }
  | { sync: 'failed'; reason: 'unexpected-status'; status: number }
  | { sync: 'failed'; reason: PlainSyncFailure }

// What a send did.
// - nothing-to-send: nothing is held;
// - applied: the reply was applied. `sent` records went; `acknowledged` of them are no longer
//   held; `unusable` of them got an answer their kind never gets; `returned` records of the
//   journal were no longer held and now are (a reply from a higher epoch returns every record
//   acknowledged before, sent or not); `epoch` is the journal's then;
// - ignored: the reply came from `replyEpoch`, lower than the journal's `epoch`, so nothing changed.
export type SendResult =
  | { sync: 'nothing-to-send' }
  | { sync: 'applied'; sent: number; acknowledged: number; unusable: number; returned: number; epoch: number }
  | { sync: 'ignored'; sent: number; replyEpoch: number; epoch: number }
  | SyncFailure

// Why a pull changed nothing: the epoch and every state stay as they were.
// - unreachable, timed-out, unexpected-status, malformed-reply: as for the post (any status but
//   200 is unexpected: the pull has no other answer);
// - storage-unavailable: the journal could not be opened; write-failed: the transaction that
//   applies the epoch failed or was aborted, so nothing of it was written.
export type PlainPullFailure = 'unreachable' | 'timed-out' | 'malformed-reply' | 'storage-unavailable' | 'write-failed'
export type PullFailure =
  | { pull: 'failed'; reason: 'unexpected-status'; status: number }
  | { pull: 'failed'; reason: PlainPullFailure }

// What a pull did. `returned` counts the records that were no longer held and now are.
// - skipped: the pull did not run (see step 6);
// - first-epoch: the journal had heard no epoch, and now has the server's;
// - new-epoch: the server's epoch is higher than the journal's `previous` one: every record is
//   held again;
// - same-epoch: the server's epoch is the journal's; nothing changed;
// - lower-ignored: the server's `pullEpoch` is lower than the journal's `epoch`; nothing changed.
export type PullResult =
  | { pull: 'skipped' }
  | { pull: 'first-epoch'; epoch: number; returned: number }
  | { pull: 'new-epoch'; previous: number; epoch: number; returned: number }
  | { pull: 'same-epoch'; epoch: number }
  | { pull: 'lower-ignored'; pullEpoch: number; epoch: number }
  | PullFailure

// What a cycle did: busy, if another context holds the sync lock and this one did nothing; else
// what its send did, and what its pull did.
export type SyncResult = { sync: 'busy' } | (SendResult & { pull: PullResult })

// A reply that passed its check, before it is applied.
type Replied = { sync: 'replied'; sent: string[]; epoch: number; items: ReplyItem[] }

const skipped = { pull: 'skipped' } as const

// One sync cycle. Never throws.
export async function syncCycle(options: SyncOptions = {}): Promise<SyncResult> {
  const environment = deviceEnvironment()
  if (environment === undefined) return { ...failed('no-environment'), pull: skipped }
  if (globalThis.indexedDB === undefined) return { ...failed('storage-unavailable'), pull: skipped }
  if (globalThis.navigator?.locks === undefined) return { ...failed('locks-unavailable'), pull: skipped }
  let core: Core
  try {
    core = await loadCore()
  } catch {
    return { ...failed('core-unavailable'), pull: skipped }
  }
  try {
    return await navigator.locks.request(syncLock, { ifAvailable: true }, async (lock) => {
      if (lock === null) return { sync: 'busy' } as const
      const replied = await send(core, environment, options)
      const sent = replied.sync === 'replied' ? await apply(core, replied, options.pause) : replied
      if (!pullsAfter(sent)) return { ...sent, pull: skipped }
      await options.pause?.('sent')
      return { ...sent, pull: await pullEpoch(core, options) }
    })
  } catch {
    // Only a pause rejects: everything else is caught where it happens.
    return { ...failed('interrupted'), pull: skipped }
  }
}

// Whether the pull runs after a send (step 6): not when the server did not answer the post, nor
// when the journal could not be read.
function pullsAfter(sent: SendResult): boolean {
  if (sent.sync !== 'failed') return true
  return !['unreachable', 'timed-out', 'storage-unavailable'].includes(sent.reason)
}

function failed(reason: PlainSyncFailure): SyncFailure {
  return { sync: 'failed', reason }
}

function pullFailed(reason: PlainPullFailure): PullFailure {
  return { pull: 'failed', reason }
}

// Steps 2 to 4, holding the lock. Throws only what `pause` throws.
async function send(
  core: Core,
  environment: number,
  { limit = batchLimit, timeout = postTimeout, pause }: SyncOptions,
): Promise<Replied | SendResult> {
  await pause?.('locked')
  let read: { entries: StoredEntry[]; epoch: number | null }
  try {
    const database = await openJournal()
    try {
      read = await readEntriesAndEpoch(database)
    } finally {
      database.close()
    }
  } catch {
    return failed('storage-unavailable')
  }
  const { entries, epoch } = read
  const batch = core.next_batch(entries.map(journalEntry), epoch, limit)
  if (batch.ids.length === 0) return { sync: 'nothing-to-send' }

  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const sent = batch.ids.map(hex)
  let parcel: Uint8Array
  try {
    parcel = core.pack(
      BigInt(environment),
      sent.map((id) => ({ body: byId.get(id)!.body, signature: byId.get(id)!.signature })),
    )
  } catch {
    return failed('pack-failed')
  }
  await pause?.('batched')

  const reply = await post(parcel, epoch, timeout)
  if ('sync' in reply) return reply
  // By record id: the same ids as were sent, each once, in any order.
  const named = new Set(reply.data.map((item) => item.id))
  if (
    reply.data.length !== sent.length ||
    named.size !== sent.length ||
    sent.some((id) => !named.has(id))
  ) {
    return failed('reply-names-other-records')
  }
  return {
    sync: 'replied',
    sent,
    epoch: reply.meta.epoch,
    items: reply.data.map((item) => ({ id: fromHex(item.id), answer: replyAnswer(item) })),
  }
}

function journalEntry(entry: StoredEntry): JournalEntry {
  return { id: fromHex(entry.id), kind: entry.kind, state: entry.state }
}

function replyAnswer(item: ParcelsDocument['data'][number]): ReplyItem['answer'] {
  const { attributes } = item
  if (attributes.answer === 'refused') return { answer: 'refused', reason: attributes.reason }
  if (attributes.answer === 'retry_later') return { answer: 'retry-later' }
  return { answer: attributes.answer }
}

// The api's documents, checked at runtime and, through `satisfies`, against the generated types.
const hex64 = z.string().regex(/^[0-9a-f]{64}$/)
const parcelsDocument = z.strictObject({
  data: z.array(
    z.strictObject({
      type: z.literal('record'),
      id: hex64,
      attributes: z.union([
        z.strictObject({ answer: z.enum(['holds', 'applied', 'retry_later']) }),
        z.strictObject({ answer: z.literal('refused'), reason: z.int().min(0) }),
      ]),
    }),
  ),
  meta: z.strictObject({
    stamp: z.string().regex(/^[0-9a-f]{16}$/),
    epoch: z.int().min(1),
  }),
}) satisfies z.ZodType<ParcelsDocument>

const damagedParcelDocument = z.strictObject({
  errors: z.tuple([z.strictObject({ code: z.literal('damaged_parcel'), detail: z.string() })]),
}) satisfies z.ZodType<DamagedParcelDocument>

const parcelTooLargeDocument = z.strictObject({
  errors: z.tuple([
    z.strictObject({
      code: z.literal('parcel_too_large'),
      detail: z.string(),
      meta: z.strictObject({ max_bytes: z.int().min(1) }),
    }),
  ]),
}) satisfies z.ZodType<ParcelTooLargeDocument>

const wrongEnvironmentDocument = z.strictObject({
  errors: z.tuple([
    z.strictObject({
      code: z.literal('wrong_environment'),
      detail: z.string(),
      meta: z.strictObject({
        parcel_environment: z.int().min(0),
        server_environment: z.int().min(0),
      }),
    }),
  ]),
}) satisfies z.ZodType<WrongEnvironmentDocument>

// Step 3: posts `parcel` with `epoch`, and gives the api's document, or why there is none.
async function post(
  parcel: Uint8Array,
  epoch: number | null,
  timeout: number,
): Promise<ParcelsDocument | SyncFailure> {
  const signal = AbortSignal.timeout(timeout)
  let response: Awaited<ReturnType<typeof postParcels>>
  try {
    response = await postParcels(
      new Blob([parcel as Uint8Array<ArrayBuffer>]),
      epoch === null ? undefined : { epoch },
      { signal },
    )
  } catch (error) {
    // The generated fetch parses every body as JSON.
    if (error instanceof SyntaxError) return failed('malformed-reply')
    return failed(signal.aborted ? 'timed-out' : 'unreachable')
  }
  switch (response.status) {
    case 200: {
      const parsed = parcelsDocument.safeParse(response.data)
      return parsed.success ? parsed.data : failed('malformed-reply')
    }
    case 400:
      return damagedParcelDocument.safeParse(response.data).success
        ? failed('damaged-parcel')
        : failed('malformed-reply')
    case 413: {
      const parsed = parcelTooLargeDocument.safeParse(response.data)
      return parsed.success
        ? { sync: 'failed', reason: 'parcel-too-large', maxBytes: parsed.data.errors[0].meta.max_bytes }
        : failed('malformed-reply')
    }
    case 421: {
      const parsed = wrongEnvironmentDocument.safeParse(response.data)
      if (!parsed.success) return failed('malformed-reply')
      const { meta } = parsed.data.errors[0]
      return {
        sync: 'failed',
        reason: 'wrong-environment',
        parcelEnvironment: meta.parcel_environment,
        serverEnvironment: meta.server_environment,
      }
    }
    default:
      return { sync: 'failed', reason: 'unexpected-status', status: response.status }
  }
}

// Step 5, holding the lock: the reply applied in one transaction that reads the journal again.
// Throws only what `pause` throws.
async function apply(core: Core, replied: Replied, pause?: SyncPause): Promise<SendResult> {
  await pause?.('replied')
  let database: IDBDatabase
  try {
    database = await openJournal()
  } catch {
    return failed('storage-unavailable')
  }
  try {
    return await applyInOneTransaction(database, core, replied)
  } catch {
    return failed('write-failed')
  } finally {
    database.close()
  }
}

function applyInOneTransaction(
  database: IDBDatabase,
  core: Core,
  { sent, epoch: replyEpoch, items }: Replied,
): Promise<SendResult> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction([recordsStore, metaStore], 'readwrite', {
      durability: 'strict',
    })
    const records = transaction.objectStore(recordsStore)
    const meta = transaction.objectStore(metaStore)
    const read = records.index(orderIndex).getAll()
    const readEpoch = meta.get(epochKey)
    const readUnusable = meta.get(unusableKey)
    let result: SendResult | undefined
    // Requests in a transaction succeed in the order they were made, so all three are read here.
    readUnusable.onsuccess = () => {
      const entries = read.result as StoredEntry[]
      const epoch = readEpoch.result as number | null
      const unusable = readUnusable.result as string[]
      let applied
      try {
        applied = core.apply_reply(entries.map(journalEntry), epoch, replyEpoch, items)
      } catch (error) {
        transaction.abort()
        reject(error)
        return
      }
      entries.forEach((entry, i) => {
        const state = applied.entries[i].state
        if (JSON.stringify(state) !== JSON.stringify(entry.state)) records.put({ ...entry, state })
      })
      if (applied.epoch !== epoch) meta.put(applied.epoch, epochKey)
      const added = applied.unusable.map(hex).filter((id) => !unusable.includes(id))
      if (added.length > 0) meta.put([...unusable, ...added], unusableKey)

      if (epoch !== null && replyEpoch < epoch) {
        result = { sync: 'ignored', sent: sent.length, replyEpoch, epoch }
        return
      }
      const after = new Map(entries.map((entry, i) => [entry.id, applied.entries[i].state.state]))
      result = {
        sync: 'applied',
        sent: sent.length,
        acknowledged: sent.filter((id) => after.get(id) !== undefined && after.get(id) !== 'held')
          .length,
        unusable: applied.unusable.length,
        returned: entries.filter(
          (entry, i) => entry.state.state !== 'held' && applied.entries[i].state.state === 'held',
        ).length,
        epoch: applied.epoch,
      }
    }
    transaction.oncomplete = () => resolve(result!)
    // Only on abort: a failed request reaches the transaction's error event first, and the
    // transaction then aborts with its error (a full disk included).
    transaction.onabort = () => reject(transaction.error)
  })
}

// The pull's document, read tolerantly (see above): checked at runtime and, through `satisfies`,
// against the generated type.
const pullDocument = z.object({
  meta: z.object({ epoch: z.int().min(1) }),
}) satisfies z.ZodType<PullDocument>

// Steps 6 and 7, holding the lock. Throws only what `pause` throws.
async function pullEpoch(core: Core, { timeout = postTimeout, pause }: SyncOptions): Promise<PullResult> {
  const seen = await askEpoch(timeout)
  if (typeof seen !== 'number') return seen
  await pause?.('pulled')
  let database: IDBDatabase
  try {
    database = await openJournal()
  } catch {
    return pullFailed('storage-unavailable')
  }
  try {
    return await seeInOneTransaction(database, core, seen)
  } catch {
    return pullFailed('write-failed')
  } finally {
    database.close()
  }
}

// Step 6: the server's epoch, or why there is none.
async function askEpoch(timeout: number): Promise<number | PullFailure> {
  const signal = AbortSignal.timeout(timeout)
  let response: Awaited<ReturnType<typeof pull>>
  try {
    response = await pull({ signal })
  } catch (error) {
    // The generated fetch parses every body as JSON.
    if (error instanceof SyntaxError) return pullFailed('malformed-reply')
    return pullFailed(signal.aborted ? 'timed-out' : 'unreachable')
  }
  // The generated type knows only 200; the api's own failures give others.
  const status: number = response.status
  if (status !== 200) return { pull: 'failed', reason: 'unexpected-status', status }
  const parsed = pullDocument.safeParse(response.data)
  return parsed.success ? parsed.data.meta.epoch : pullFailed('malformed-reply')
}

// Step 7: the server's epoch `seen` applied in one transaction that reads the journal again.
function seeInOneTransaction(database: IDBDatabase, core: Core, seen: number): Promise<PullResult> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction([recordsStore, metaStore], 'readwrite', {
      durability: 'strict',
    })
    const records = transaction.objectStore(recordsStore)
    const meta = transaction.objectStore(metaStore)
    const read = records.index(orderIndex).getAll()
    const readEpoch = meta.get(epochKey)
    let result: PullResult | undefined
    // Requests in a transaction succeed in the order they were made, so both are read here.
    readEpoch.onsuccess = () => {
      const entries = read.result as StoredEntry[]
      const epoch = readEpoch.result as number | null
      let heard
      try {
        heard = core.see_epoch(entries.map(journalEntry), epoch, seen)
      } catch (error) {
        transaction.abort()
        reject(error)
        return
      }
      let returned = 0
      entries.forEach((entry, i) => {
        const state = heard.entries[i].state
        if (JSON.stringify(state) === JSON.stringify(entry.state)) return
        records.put({ ...entry, state })
        if (entry.state.state !== 'held' && state.state === 'held') returned++
      })
      if (heard.epoch !== epoch) meta.put(heard.epoch, epochKey)

      if (epoch === null) result = { pull: 'first-epoch', epoch: heard.epoch, returned }
      else if (seen > epoch) result = { pull: 'new-epoch', previous: epoch, epoch: heard.epoch, returned }
      else if (seen === epoch) result = { pull: 'same-epoch', epoch }
      else result = { pull: 'lower-ignored', pullEpoch: seen, epoch }
    }
    transaction.oncomplete = () => resolve(result!)
    // Only on abort: a failed request reaches the transaction's error event first, and the
    // transaction then aborts with its error (a full disk included).
    transaction.onabort = () => reject(transaction.error)
  })
}
