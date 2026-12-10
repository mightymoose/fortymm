/// <reference types="node" />
// What the sync cycle's tests (sync.test.ts, sync-pull.test.ts) share: journals stored straight
// into IndexedDB, read back the same way, the sync lock held as another context would, and a
// stubbed fetch standing in for the api. Nothing here asks sync.ts anything.
import { vi } from 'vitest'
import type { Core, RecordKind } from '../core/load-core.ts'
import { syncLock } from '../device/locks.ts'
import { epochKey, metaStore, openJournal, recordsStore, unusableKey } from './journal-database.ts'
import { readJournal } from './journal-reader.ts'
import { idOf, realRecords, seeded, stateOf } from './sync-cases.ts'
import type { TestRecord } from './test-records.ts'

export type CaseEntry = [number, RecordKind, string]
// The environment every cycle here runs in (compose's).
export const environment = 3
// How many cases each behaviour and each failure reason gets.
export const perBehaviour = 25

// A stored journal: each case number's real record, its kind and state, in the case's order.
export type Stored = { records: Map<number, TestRecord>; entries: CaseEntry[]; epoch: number | null; unusable: string[] }

export async function store({ records, entries, epoch, unusable }: Stored): Promise<void> {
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
export async function writeMeta(epoch: number | null, unusable: string[]): Promise<void> {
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

export async function readMetaRaw(): Promise<{ epoch: unknown; unusable: unknown }> {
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
export async function snapshot(records: Map<number, TestRecord>) {
  const names = new Map([...records].map(([n, r]) => [r.id, n]))
  const journal = (await readJournal()).map((entry) => ({
    entry: names.get(entry.id) ?? entry.id,
    state: entry.state,
  }))
  return { journal, ...(await readMetaRaw()) }
}

// What a stored journal is, before anything changes it.
export function asStored({ entries, epoch, unusable }: Stored) {
  return {
    journal: entries.map(([n, , state]) => ({ entry: n, state: stateOf(state) })),
    epoch,
    unusable,
  }
}

// What was posted: the path, the query, and the ids of the parcel's records in its order.
export type Posted = { path: string; query: string; ids: string[] }
// What was asked of the pull: the method, the path and the query.
export type Pulled = { method: string; path: string; query: string }

export type Respond = (posted: Posted, signal: AbortSignal | undefined) => Promise<Response>
export type RespondToPull = (signal: AbortSignal | undefined) => Promise<Response>

// Stubs fetch: a post is unpacked with `core` and answered by `respond`, anything else is taken
// for a pull and answered by `pull` (by default a 503, so that it changes nothing). Gives the
// lists of what was posted and pulled, as it happens.
export function serveBoth(
  core: Core,
  respond: Respond,
  pull: RespondToPull = async () => json(503, {}),
): { posts: Posted[]; pulls: Pulled[] } {
  const posts: Posted[] = []
  const pulls: Pulled[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const where = new URL(url, 'http://device.test')
    if (init.method !== 'POST') {
      pulls.push({ method: init.method ?? 'GET', path: where.pathname, query: where.search })
      return pull(init.signal ?? undefined)
    }
    const parcel = core.unpack(new Uint8Array(await (init.body as Blob).arrayBuffer()))
    const posted = {
      path: where.pathname,
      query: where.search,
      ids: parcel.records.map((r) => idOf(r.body)),
    }
    posts.push(posted)
    return respond(posted, init.signal ?? undefined)
  })
  return { posts, pulls }
}

// What a cycle's pull gives when the stand-in answers it with its default 503.
export const pullAnswered503 = { pull: 'failed', reason: 'unexpected-status', status: 503 } as const

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}


// Ids no journal here holds, for the list of records whose answer could not be used.
export function strangers(random: () => number, count: number): string[] {
  return Array.from({ length: count }, () =>
    Array.from({ length: 32 }, () => Math.floor(random() * 256).toString(16).padStart(2, '0')).join(''),
  )
}

export function stubEnvironment() {
  vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(environment))
}

// The cases a group of tests runs: `count` spread over the whole list.
export function spread<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items
  return Array.from({ length: count }, (_, i) => items[Math.floor((i * items.length) / count)])
}

// Holds the sync lock as another context would, until the returned function is called.
export async function holdSyncLock(): Promise<() => void> {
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

export type Journal = { journal: CaseEntry[]; epoch: number | null }

export function storedJournal(journal: Journal, seed: number): Stored | undefined {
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
export function storedJournals(journals: Journal[], count: number, seedBase: number): Stored[] {
  return spread(journals, count * 2)
    .map((journal, i) => storedJournal(journal, seedBase + i))
    .filter((s): s is Stored => s !== undefined)
    .slice(0, count)
}

export const describeStored = (s: Stored) =>
  `${s.entries.length} entries, epoch ${s.epoch ?? 'none'}`
