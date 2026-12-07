import type { RecordKind, RecordState } from '../core/load-core.ts'

// Where the journal is kept (design 5.4, the Web row): one IndexedDB database with one store of
// records keyed by record id, and beside it the newest epoch the device has heard and the list of
// records whose answer it could not use (design 5, "Backlogs" and "A new epoch").

export const journalDatabase = 'fortymm-journal'
export const recordsStore = 'records'
export const metaStore = 'meta'
// The index on each entry's place in the journal, its `order`. Unique: no two entries share one.
export const orderIndex = 'order'
// The keys of the two values in the meta store.
export const epochKey = 'epoch'
export const unusableKey = 'unusable'

// One record in the journal. `order` gives the order in which it entered the journal (design 5.4:
// "each record is stored with a counter"); the first record is 1. The body and signature are the
// bytes as signed, stored and later sent unchanged.
export type StoredEntry = {
  // The record id, lower-case hex: the SHA-256 of the body.
  id: string
  order: number
  body: Uint8Array
  signature: Uint8Array
  kind: RecordKind
  state: RecordState
}

// The meta store's values: the epoch is null until the device hears one (never 0: the server's
// start at 1), and the unusable list holds record ids in hex.
export type JournalMeta = { epoch: number | null; unusable: string[] }

// Opens the journal, creating it with an empty journal, no epoch and an empty unusable list the
// first time. Rejects if IndexedDB refuses.
export function openJournal(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(journalDatabase, 1)
    let gaveUp = false
    request.onupgradeneeded = () => {
      const database = request.result
      database
        .createObjectStore(recordsStore, { keyPath: 'id' })
        .createIndex(orderIndex, 'order', { unique: true })
      const meta = database.createObjectStore(metaStore)
      meta.add(null, epochKey)
      meta.add([], unusableKey)
    }
    request.onsuccess = () => {
      const database = request.result
      // A newer version opened elsewhere: let it upgrade rather than hold it up.
      database.onversionchange = () => database.close()
      // Opened after the caller was told it was blocked: nobody will close it, so close it now.
      if (gaveUp) database.close()
      else resolve(database)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => {
      gaveUp = true
      reject(new Error('The journal database is blocked'))
    }
  })
}

// Every entry, in journal order.
export function readEntries(database: IDBDatabase): Promise<StoredEntry[]> {
  return new Promise((resolve, reject) => {
    const request = database
      .transaction(recordsStore, 'readonly')
      .objectStore(recordsStore)
      .index(orderIndex)
      .getAll()
    request.onsuccess = () => resolve(request.result as StoredEntry[])
    request.onerror = () => reject(request.error)
  })
}

// The epoch and the unusable list, read together.
export function readMeta(database: IDBDatabase): Promise<JournalMeta> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(metaStore, 'readonly')
    const store = transaction.objectStore(metaStore)
    const epoch = store.get(epochKey)
    const unusable = store.get(unusableKey)
    transaction.oncomplete = () =>
      resolve({ epoch: epoch.result as number | null, unusable: unusable.result as string[] })
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}

// Every entry, in journal order, and the epoch, read in one transaction so they agree.
export function readEntriesAndEpoch(
  database: IDBDatabase,
): Promise<{ entries: StoredEntry[]; epoch: number | null }> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction([recordsStore, metaStore], 'readonly')
    const entries = transaction.objectStore(recordsStore).index(orderIndex).getAll()
    const epoch = transaction.objectStore(metaStore).get(epochKey)
    transaction.oncomplete = () =>
      resolve({ entries: entries.result as StoredEntry[], epoch: epoch.result as number | null })
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}
