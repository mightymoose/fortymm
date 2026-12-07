/// <reference types="node" />
// The sync cycle (sync.ts) against a stand-in for POST /api/v1/parcels: a stubbed fetch that
// unpacks what was posted with the core and answers as each case says. Each test runs one cycle
// on a journal stored straight into IndexedDB and compares everything it left behind (what it
// returned, what it posted, every entry's state, the epoch and the list of records whose answer
// could not be used) with what is expected, in one comparison.
//
// Expected results never come from sync.ts. A reply's effect comes from the core's own case file
// (core/vectors/journal.json, written from the SyncDecisions Dafny spec) through sync-cases.ts, or,
// for replies built here, from the core's apply_reply, which that file checks (core/journal.test.ts).
// A cycle that changes nothing must leave the journal exactly as it was stored.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadCore, type Core, type JournalEntry, type RecordKind, type RecordState } from '../core/load-core.ts'
import { syncLock } from '../device/locks.ts'
import { fromHex } from '../lib/hex.ts'
import { epochKey, metaStore, openJournal, recordsStore, unusableKey } from './journal-database.ts'
import { readJournal } from './journal-reader.ts'
import {
  attributesOf,
  cycleCases,
  era,
  heldJournals,
  idOf,
  realRecords,
  seeded,
  sendOrder,
  settledJournals,
  shuffled,
  stateOf,
  type CycleCase,
  type Era,
} from './sync-cases.ts'
import { syncCycle, type SyncOptions, type SyncResult } from './sync.ts'
import type { TestRecord } from './test-records.ts'

type CaseEntry = [number, RecordKind, string]
// The environment every cycle here runs in (compose's).
const environment = 3
// How many cases each behaviour and each failure reason gets.
const perBehaviour = 25

let core: Core
beforeAll(async () => {
  core = await loadCore()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

// A stored journal: each case number's real record, its kind and state, in the case's order.
type Stored = { records: Map<number, TestRecord>; entries: CaseEntry[]; epoch: number | null; unusable: string[] }

async function store({ records, entries, epoch, unusable }: Stored): Promise<void> {
  const database = await openJournal()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction([recordsStore, metaStore], 'readwrite')
      entries.forEach(([n, kind, state], i) => {
        const r = records.get(n)!
        transaction.objectStore(recordsStore).add({
          id: r.id,
          order: i + 1,
          body: r.record.body,
          signature: r.record.signature,
          kind,
          state: stateOf(state),
        })
      })
      transaction.objectStore(metaStore).put(epoch, epochKey)
      transaction.objectStore(metaStore).put(unusable, unusableKey)
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

// Writes the epoch and the list straight into the journal, as another context would.
async function writeMeta(epoch: number | null, unusable: string[]): Promise<void> {
  const database = await openJournal()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(metaStore, 'readwrite')
      transaction.objectStore(metaStore).put(epoch, epochKey)
      transaction.objectStore(metaStore).put(unusable, unusableKey)
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

async function readMetaRaw(): Promise<{ epoch: unknown; unusable: unknown }> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('fortymm-journal')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction('meta', 'readonly')
      const epoch = transaction.objectStore('meta').get('epoch')
      const unusable = transaction.objectStore('meta').get('unusable')
      transaction.oncomplete = () => resolve({ epoch: epoch.result, unusable: unusable.result })
      transaction.onerror = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

// The journal as it now stands, read straight from IndexedDB: each entry by case number (or id),
// with its state, then the epoch and the list.
async function snapshot(records: Map<number, TestRecord>) {
  const names = new Map([...records].map(([n, r]) => [r.id, n]))
  const journal = (await readJournal()).map((entry) => ({
    entry: names.get(entry.id) ?? entry.id,
    state: entry.state,
  }))
  return { journal, ...(await readMetaRaw()) }
}

// What a stored journal is, before anything changes it.
function asStored({ entries, epoch, unusable }: Stored) {
  return {
    journal: entries.map(([n, , state]) => ({ entry: n, state: stateOf(state) })),
    epoch,
    unusable,
  }
}

// What was posted: the path, the query, and the ids of the parcel's records in its order.
type Posted = { path: string; query: string; ids: string[] }

// Stubs fetch with `respond`, and gives the list of what was posted, as it is posted.
function serve(respond: (posted: Posted, signal: AbortSignal | undefined) => Promise<Response>): Posted[] {
  const posts: Posted[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const where = new URL(url, 'http://device.test')
    const parcel = core.unpack(new Uint8Array(await (init.body as Blob).arrayBuffer()))
    const posted = {
      path: where.pathname,
      query: where.search,
      ids: parcel.records.map((r) => idOf(r.body)),
    }
    posts.push(posted)
    return respond(posted, init.signal ?? undefined)
  })
  return posts
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// The api's document for answers by record id (hex) and an epoch.
function replyDocument(items: [string, string][], epoch: number) {
  return {
    data: items.map(([id, name]) => ({ type: 'record', id, attributes: attributesOf(name) })),
    meta: { stamp: '0'.repeat(16), epoch },
  }
}

// Ids no journal here holds, for the list of records whose answer could not be used.
function strangers(random: () => number, count: number): string[] {
  return Array.from({ length: count }, () =>
    Array.from({ length: 32 }, () => Math.floor(random() * 256).toString(16).padStart(2, '0')).join(''),
  )
}

function stubEnvironment() {
  vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(environment))
}

// The cases a group of tests runs: `count` spread over the whole list.
function spread<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items
  return Array.from({ length: count }, (_, i) => items[Math.floor((i * items.length) / count)])
}

// --- A reply applied, as the core's case file says ------------------------------------------

// `strangersOnly`: the stored list holds none of the case's own records, so every reply that lists
// one adds to it.
type Run = { cycle: CycleCase; seed: number; strangersOnly?: boolean }

// A case's journal stored, with a list holding two strangers and, when the case lists one, one of
// the case's own (so a second listing must not repeat it).
function prepared({ cycle, seed, strangersOnly }: Run): Stored & { random: () => number } {
  const random = seeded(seed * 1009 + cycle.index)
  const records = realRecords(cycle.journal, seed)!
  const own = strangersOnly ? [] : cycle.expected.unusable.slice(0, 1).map((n) => records.get(n)!.id)
  return {
    records,
    entries: cycle.journal,
    epoch: cycle.epoch,
    unusable: [...strangers(random, 2), ...own],
    random,
  }
}

// What the cycle must leave behind for `run`, from the case file.
function expectedAfter(run: Run, stored: Stored, queryEpoch: number | null = run.cycle.epoch) {
  const { cycle } = run
  const id = (n: number) => stored.records.get(n)!.id
  const sent = sendOrder(cycle.journal).slice(0, cycle.limit)
  const lower = era(cycle) === 'lower'
  const after = new Map(cycle.expected.journal.map(([n, , state]) => [n, state]))
  const added = cycle.expected.unusable.map(id).filter((u) => !stored.unusable.includes(u))
  const result: SyncResult = lower
    ? { sync: 'ignored', sent: sent.length, replyEpoch: cycle.reply_epoch, epoch: cycle.epoch! }
    : {
        sync: 'applied',
        sent: sent.length,
        acknowledged: sent.filter((n) => after.get(n) !== 'held').length,
        unusable: cycle.expected.unusable.length,
        epoch: cycle.expected.epoch,
      }
  return {
    result,
    posts: [
      {
        path: '/api/v1/parcels',
        query: queryEpoch === null ? '' : `?epoch=${queryEpoch}`,
        ids: sent.map(id),
      },
    ],
    journal: cycle.expected.journal.map(([n, , state]) => ({ entry: n, state: stateOf(state) })),
    epoch: cycle.expected.epoch,
    unusable: [...stored.unusable, ...added],
  }
}

// The case's reply, in a shuffled order, as the api's document.
function caseReply(run: Run, stored: Stored, random: () => number) {
  const items = shuffled(run.cycle.reply, random).map(
    ([n, name]) => [stored.records.get(n)!.id, name] as [string, string],
  )
  return replyDocument(items, run.cycle.reply_epoch)
}

async function runCase(run: Run, options: SyncOptions = {}) {
  stubEnvironment()
  const stored = prepared(run)
  await store(stored)
  const document = caseReply(run, stored, stored.random)
  const posts = serve(async () => json(200, document))
  const result = await syncCycle({ limit: run.cycle.limit, ...options })
  return { result, posts, ...(await snapshot(stored.records)) }
}

function runs(eraWanted: Era | 'unusable'): Run[] {
  const chosen = cycleCases.filter((c) =>
    eraWanted === 'unusable' ? c.expected.unusable.length > 0 : era(c) === eraWanted,
  )
  return spread(chosen, perBehaviour).map((cycle, i) => ({
    cycle,
    seed: i + 1,
    strangersOnly: eraWanted === 'unusable',
  }))
}

const label = (run: Run) => `case ${run.cycle.index}`

describe('a reply applied, as the core\'s case file says', () => {
  it.each(runs('none').map((r) => [label(r), r] as const))(
    'a journal that has heard no epoch hears its first (%s)',
    async (_, run) => {
      const stored = prepared(run)
      expect(await runCase(run)).toEqual(expectedAfter(run, stored))
    },
  )

  it.each(runs('same').map((r) => [label(r), r] as const))(
    'a reply from the epoch the journal has heard (%s)',
    async (_, run) => {
      const stored = prepared(run)
      expect(await runCase(run)).toEqual(expectedAfter(run, stored))
    },
  )

  // The case file has 24 such cases whose reply names exactly what one cycle sends.
  it.each(runs('higher').map((r) => [label(r), r] as const))(
    'a restore heard in a reply: a reply from a higher epoch (%s)',
    async (_, run) => {
      const stored = prepared(run)
      expect(await runCase(run)).toEqual(expectedAfter(run, stored))
    },
  )

  it.each(runs('lower').map((r) => [label(r), r] as const))(
    'a reply from a lower epoch changes nothing (%s)',
    async (_, run) => {
      const stored = prepared(run)
      expect(await runCase(run)).toEqual(expectedAfter(run, stored))
    },
  )

  it.each(runs('unusable').map((r) => [label(r), r] as const))(
    'an answer the kind never gets is listed, and the list kept (%s)',
    async (_, run) => {
      const stored = prepared(run)
      expect(await runCase(run)).toEqual(expectedAfter(run, stored))
    },
  )
})

// --- The lock --------------------------------------------------------------------------------

// Holds the sync lock as another context would, until the returned function is called.
async function holdSyncLock(): Promise<() => void> {
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await new Promise<void>((granted) => {
    void navigator.locks.request(syncLock, () => {
      granted()
      return held
    })
  })
  return release
}

type Journal = { journal: CaseEntry[]; epoch: number | null }

function storedJournal(journal: Journal, seed: number): Stored | undefined {
  const records = realRecords(journal.journal, seed)
  if (records === undefined) return undefined
  return {
    records,
    entries: journal.journal,
    epoch: journal.epoch,
    unusable: strangers(seeded(seed), seed % 3),
  }
}

// `count` journals spread over `journals`, each stored with real records.
function storedJournals(journals: Journal[], count: number, seedBase: number): Stored[] {
  return spread(journals, count * 2)
    .map((journal, i) => storedJournal(journal, seedBase + i))
    .filter((s): s is Stored => s !== undefined)
    .slice(0, count)
}

const describeStored = (s: Stored) =>
  `${s.entries.length} entries, epoch ${s.epoch ?? 'none'}`

describe('the sync lock', () => {
  it.each(storedJournals(heldJournals, perBehaviour, 100).map((s) => [describeStored(s), s] as const))(
    'a cycle while another context holds the lock is busy and changes nothing (%s)',
    async (_, stored) => {
      stubEnvironment()
      await store(stored)
      const posts = serve(async () => json(503, {}))
      const release = await holdSyncLock()
      const result = await syncCycle()
      release()
      expect({ result, posts, ...(await snapshot(stored.records)) }).toEqual({
        result: { sync: 'busy' },
        posts: [],
        ...asStored(stored),
      })
    },
  )

  it.each(runs('same').concat(runs('none')).slice(0, perBehaviour).map((r) => [label(r), r] as const))(
    'a second cycle while the first applies its reply is busy (%s)',
    async (_, run) => {
      let second: Promise<SyncResult> | undefined
      await runCase(run, {
        pause: async (step) => {
          if (step === 'replied') second = syncCycle()
          if (step === 'replied') await second
        },
      })
      expect(await second).toEqual({ sync: 'busy' })
    },
  )
})

describe('nothing held', () => {
  it.each(storedJournals(settledJournals, perBehaviour, 200).map((s) => [describeStored(s), s] as const))(
    'a cycle with nothing held posts nothing and changes nothing (%s)',
    async (_, stored) => {
      stubEnvironment()
      await store(stored)
      const posts = serve(async () => json(503, {}))
      const result = await syncCycle()
      expect({ result, posts, ...(await snapshot(stored.records)) }).toEqual({
        result: { sync: 'nothing-to-send' },
        posts: [],
        ...asStored(stored),
      })
    },
  )
})

// --- The apply -------------------------------------------------------------------------------

describe('the apply', () => {
  // The journal hears its epoch and gains to its list while the post is out, as a pull or a cycle
  // that took the lock over would. The apply must work on the journal as it now is.
  const changing = cycleCases
    .filter((c) => c.epoch !== null && (era(c) === 'lower' || era(c) === 'same'))
  it.each(spread(changing, perBehaviour).map((cycle, i) => [`case ${cycle.index}`, { cycle, seed: i + 300 }] as const))(
    'reads the journal again: an epoch and a list written while the post was out are used (%s)',
    async (_, run) => {
      stubEnvironment()
      const stored = prepared(run)
      await store({ ...stored, epoch: null, unusable: [] })
      const document = caseReply(run, stored, stored.random)
      const posts = serve(async () => json(200, document))
      const result = await syncCycle({
        limit: run.cycle.limit,
        pause: async (step) => {
          if (step === 'replied') await writeMeta(run.cycle.epoch, stored.unusable)
        },
      })
      expect({ result, posts, ...(await snapshot(stored.records)) }).toEqual(
        expectedAfter(run, stored, null),
      )
    },
  )

  // The write of the epoch or the list fails: nothing of the reply may be left, the states
  // included, so all of it must be one transaction.
  const writing = cycleCases.filter(
    (c) =>
      era(c) !== 'lower' &&
      (c.expected.epoch !== c.epoch || c.expected.unusable.length > 0) &&
      JSON.stringify(c.expected.journal) !== JSON.stringify(c.journal),
  )
  it.each(spread(writing, perBehaviour).map((cycle, i) => [`case ${cycle.index}`, { cycle, seed: i + 400 }] as const))(
    'a failed write of the epoch or the list leaves the states unchanged too (%s)',
    async (_, run) => {
      stubEnvironment()
      // Only strangers on the list, so the reply always adds to it or changes the epoch.
      const stored = { ...prepared(run), unusable: prepared(run).unusable.slice(0, 2) }
      await store(stored)
      const document = caseReply(run, stored, stored.random)
      serve(async () => json(200, document))
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
        if (this.name === metaStore) {
          this.transaction.abort()
          throw new DOMException('the disk is full', 'QuotaExceededError')
        }
        return put.apply(this, args)
      }
      let result: SyncResult
      try {
        result = await syncCycle({ limit: run.cycle.limit })
      } finally {
        IDBObjectStore.prototype.put = put
      }
      const { journal, epoch, unusable } = asStored(stored)
      expect({ result, ...(await snapshot(stored.records)) }).toEqual({
        result: { sync: 'failed', reason: 'write-failed' },
        journal,
        epoch,
        unusable,
      })
    },
  )

  // A reply in the reverse of the parcel's order, with a different answer first: each answer must
  // go to the record its id names. The expected states come from the core's apply_reply.
  const several = heldJournals.filter((j) => j.journal.filter(([, , s]) => s === 'held').length >= 2)
  it.each(storedJournals(several, perBehaviour, 500).map((s) => [describeStored(s), s] as const))(
    'answers go to the records their ids name, in any order (%s)',
    async (_, stored) => {
      stubEnvironment()
      await store(stored)
      const sent = sendOrder(stored.entries)
      const kindOf = new Map(stored.entries.map(([n, kind]) => [n, kind]))
      const answers = [...sent].reverse().map((n, i) => {
        const fitting = kindOf.get(n) === 'request' ? 'applied' : 'holds'
        return [n, i === 0 ? 'retry_later' : fitting] as [number, string]
      })
      const replyEpoch = stored.epoch ?? 1
      const id = (n: number) => stored.records.get(n)!.id
      serve(async () => json(200, replyDocument(answers.map(([n, a]) => [id(n), a]), replyEpoch)))
      await syncCycle()
      const journalEntries: JournalEntry[] = stored.entries.map(([n, kind, state]) => ({
        id: fromHex(id(n)),
        kind,
        state: stateOf(state),
      }))
      const applied = core.apply_reply(
        journalEntries,
        stored.epoch,
        replyEpoch,
        answers.map(([n, a]) => ({
          id: fromHex(id(n)),
          answer: a === 'retry_later' ? { answer: 'retry-later' } : (stateOf(a) as Extract<RecordState, { state: 'acknowledged' }>).answer,
        })),
      )
      expect((await snapshot(stored.records)).journal).toEqual(
        stored.entries.map(([n], i) => ({ entry: n, state: applied.entries[i].state })),
      )
    },
  )
})

// --- The epoch posted --------------------------------------------------------------------------

describe('the epoch posted', () => {
  const unheard = heldJournals.filter((j) => j.epoch === null)
  it.each(storedJournals(unheard, perBehaviour, 600).map((s) => [describeStored(s), s] as const))(
    'a journal that has never heard an epoch posts none, not 0 (%s)',
    async (_, stored) => {
      stubEnvironment()
      await store(stored)
      const posts = serve(async () => json(503, {}))
      await syncCycle()
      expect(posts.map((p) => p.query)).toEqual([''])
    },
  )

  const heard = heldJournals.filter((j) => j.epoch !== null)
  it.each(storedJournals(heard, perBehaviour, 700).map((s) => [describeStored(s), s] as const))(
    'a journal that has heard an epoch posts it (%s)',
    async (_, stored) => {
      stubEnvironment()
      await store(stored)
      const posts = serve(async () => json(503, {}))
      await syncCycle()
      expect(posts.map((p) => p.query)).toEqual([`?epoch=${stored.epoch}`])
    },
  )
})

// --- Why a cycle changed nothing -----------------------------------------------------------------

type Answering = (posted: Posted, signal: AbortSignal | undefined, i: number) => Promise<Response>

// Each failure reason: how the stand-in answers, the result expected, and options for the cycle.
const failures: {
  why: string
  answer: Answering
  result: (i: number) => SyncResult
  options?: SyncOptions
}[] = [
  {
    why: 'a 400 for a damaged parcel',
    answer: async () => json(400, { errors: [{ code: 'damaged_parcel', detail: 'the bytes are not a parcel' }] }),
    result: () => ({ sync: 'failed', reason: 'damaged-parcel' }),
  },
  {
    why: 'a 413 for a parcel too large',
    answer: async (_p, _s, i) =>
      json(413, {
        errors: [
          { code: 'parcel_too_large', detail: 'a parcel is at most so many bytes', meta: { max_bytes: 1_048_576 - i * 1000 } },
        ],
      }),
    result: (i) => ({ sync: 'failed', reason: 'parcel-too-large', maxBytes: 1_048_576 - i * 1000 }),
  },
  {
    why: 'a 421 for another environment',
    answer: async (_p, _s, i) =>
      json(421, {
        errors: [
          {
            code: 'wrong_environment',
            detail: 'the parcel is for another environment',
            meta: { parcel_environment: environment, server_environment: [1, 2, 4, 2 ** 40][i % 4] },
          },
        ],
      }),
    result: (i) => ({
      sync: 'failed',
      reason: 'wrong-environment',
      parcelEnvironment: environment,
      serverEnvironment: [1, 2, 4, 2 ** 40][i % 4],
    }),
  },
  {
    why: 'a malformed reply',
    answer: async (posted, _s, i) => malformed(posted, i),
    result: () => ({ sync: 'failed', reason: 'malformed-reply' }),
  },
  {
    why: 'a status the api does not give',
    answer: async (_p, _s, i) => {
      const status = unexpectedStatuses[i % unexpectedStatuses.length]
      return status === 204 ? new Response(null, { status }) : json(status, { detail: 'no' })
    },
    result: (i) => ({ sync: 'failed', reason: 'unexpected-status', status: unexpectedStatuses[i % unexpectedStatuses.length] }),
  },
  {
    why: 'no reply: the post fails',
    answer: async () => {
      throw new TypeError('fetch failed')
    },
    result: () => ({ sync: 'failed', reason: 'unreachable' }),
  },
  {
    why: 'no reply within the time allowed',
    answer: (_p, signal) =>
      new Promise((_resolve, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason))
      }),
    result: () => ({ sync: 'failed', reason: 'timed-out' }),
    options: { timeout: 5 },
  },
  {
    why: 'a reply that names other records',
    answer: async (posted, _s, i) => json(200, replyDocument(otherRecords(posted.ids, i), 1)),
    result: () => ({ sync: 'failed', reason: 'reply-names-other-records' }),
  },
]

const unexpectedStatuses = [
  500, 502, 503, 504, 404, 401, 403, 405, 409, 422, 429, 201, 202, 204, 206, 418, 451, 507, 410,
  411, 415, 431, 505, 520, 599,
]

// A reply whose body is not the api's document for its status, a different way for each i.
function malformed(posted: Posted, i: number): Response {
  const good = replyDocument(posted.ids.map((id) => [id, 'holds']), 1)
  const ways: (() => Response)[] = [
    () => new Response('not json', { status: 200 }),
    () => json(200, { data: good.data }),
    () => json(200, { meta: good.meta }),
    () => json(200, { ...good, extra: 1 }),
    () => json(200, { ...good, meta: { ...good.meta, epoch: 0 } }),
    () => json(200, { ...good, meta: { ...good.meta, epoch: 1.5 } }),
    () => json(200, { ...good, meta: { stamp: 'short', epoch: 1 } }),
    () => json(200, { ...good, data: good.data.map((d) => ({ ...d, id: d.id.toUpperCase() })) }),
    () => json(200, { ...good, data: good.data.map((d) => ({ ...d, attributes: { answer: 'held' } })) }),
    () => json(200, { ...good, data: good.data.map((d) => ({ ...d, attributes: { answer: 'refused' } })) }),
    () => json(200, { ...good, data: good.data.map((d) => ({ ...d, type: 'records' })) }),
    () => json(200, { ...good, data: good.data.map((d) => ({ ...d, attributes: { answer: 'holds', reason: 1 } })) }),
    () => json(200, { ...good, data: good.data.map((d) => ({ ...d, attributes: { answer: 'refused', reason: -1 } })) }),
    () => json(200, []),
    () => json(200, null),
    () => json(400, { errors: [{ code: 'wrong_environment', detail: 'x' }] }),
    () => json(400, {}),
    () => new Response('<html>', { status: 400 }),
    () => json(413, { errors: [{ code: 'parcel_too_large', detail: 'x' }] }),
    () => json(413, { errors: [{ code: 'damaged_parcel', detail: 'x' }] }),
    () => json(421, { errors: [{ code: 'wrong_environment', detail: 'x' }] }),
    () => json(421, { errors: [{ code: 'wrong_environment', detail: 'x', meta: { parcel_environment: -1, server_environment: 1 } }] }),
    () => json(421, { errors: [] }),
    () => json(400, { errors: [{ code: 'damaged_parcel', detail: 'x' }, { code: 'damaged_parcel', detail: 'y' }] }),
    () => new Response('{"data": [', { status: 200 }),
  ]
  return ways[i % ways.length]()
}

// A reply that does not name exactly `sent`, each once, a different way for each i. Every answer
// would acknowledge, so a reply applied anyway changes the journal.
function otherRecords(sent: string[], i: number): [string, string][] {
  const stranger = idOf(new Uint8Array([i, 1, 2, 3]))
  const ways: (() => string[])[] = [
    () => sent.slice(1),
    () => [...sent, stranger],
    () => (sent.length > 1 ? [sent[0], ...sent.slice(0, -1)] : [stranger]),
    () => [...sent, sent[0]],
    () => sent.map((_, j) => idOf(new Uint8Array([i, j]))),
    () => [stranger, ...sent.slice(1)],
  ]
  return ways[i % ways.length]().map((id) => [id, 'holds'])
}

describe('a cycle that changes nothing', () => {
  for (const [f, failure] of failures.entries()) {
    it.each(storedJournals(heldJournals, perBehaviour, 1000 + f * 100).map((s, i) => [describeStored(s), s, i] as const))(
      `${failure.why}: every record stays held, the epoch and the list as they were (%s)`,
      async (_, stored, i) => {
        stubEnvironment()
        await store(stored)
        serve((posted, signal) => failure.answer(posted, signal, i))
        const result = await syncCycle(failure.options)
        expect({ result, ...(await snapshot(stored.records)) }).toEqual({
          result: failure.result(i),
          ...asStored(stored),
        })
      },
    )
  }
})
