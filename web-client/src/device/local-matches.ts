import { z } from 'zod'
import { appendLock } from './locks.ts'

// The matches saved on this device that the server may not have yet: a view of the journal, kept
// in IndexedDB, one row per match keyed by its computed id (the id the server will give it too).
// A view is a cache: what it says comes from the journal, and it can be deleted and rebuilt.
//
// Temporary: the journal doesn't exist yet, so saveLocalMatch writes rows directly (for tests and
// the dev server's seed). The journal's view replaces it; readers of the table don't change.

const id = z.string().regex(/^[0-9a-f]{64}$/)

const localPlayer = z.object({
  id,
  // Only once the server has confirmed it. Without it the name shown is the provisional
  // generated one, worked out from the id.
  username: z.string().optional(),
})

const localSide = z.object({
  players: z.array(localPlayer).min(1),
  gamesWon: z.number().int().nonnegative(),
})

export const localMatchRow = z.object({
  id,
  playedAt: z.iso.datetime({ offset: true }),
  bestOf: z.number().int().positive(),
  rated: z.boolean(),
  sides: z.tuple([localSide, localSide]),
  savedAt: z.iso.datetime({ offset: true }),
})

export type LocalMatchRow = z.infer<typeof localMatchRow>

export const localMatchesDatabase = 'fortymm-local-matches'
const store = 'matches'

const changes = new EventTarget()

// Calls `onChange` whenever the table is written in this page; returns the unsubscribe.
export function subscribeLocalMatches(onChange: () => void) {
  changes.addEventListener('change', onChange)
  return () => changes.removeEventListener('change', onChange)
}

function changed() {
  changes.dispatchEvent(new Event('change'))
}

// Every row. With no IndexedDB nothing can have been saved, so there are none. Throws if the
// database won't open or a row isn't one.
export async function readLocalMatches(): Promise<LocalMatchRow[]> {
  if (globalThis.indexedDB === undefined) return []
  const database = await openDatabase()
  try {
    const rows = await new Promise<unknown>((resolve, reject) => {
      const request = database.transaction(store, 'readonly').objectStore(store).getAll()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    return z.array(localMatchRow).parse(rows)
  } finally {
    database.close()
  }
}

// Temporary, until the journal writes this view: saves `row`, replacing any row with its id.
// It runs inside the journal's append lock, as the journal's own write of the view will, so it
// never lands in the middle of another tab's append.
export async function saveLocalMatch(row: LocalMatchRow): Promise<void> {
  await navigator.locks.request(appendLock, async () => {
    const database = await openDatabase()
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(store, 'readwrite', { durability: 'strict' })
        transaction.objectStore(store).put(localMatchRow.parse(row))
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
      })
    } finally {
      database.close()
    }
  })
  changed()
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(localMatchesDatabase, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(store, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('The local matches database is blocked'))
  })
}
