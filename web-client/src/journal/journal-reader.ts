// Reads the journal straight from IndexedDB for the tests, apart from the code under test: every
// entry of the `fortymm-journal` database's `records` store, sorted by `order` here. An absent
// database reads as an empty journal (and is not created).

export type RawEntry = {
  id: string
  order: number
  body: Uint8Array
  signature: Uint8Array
  kind: string
  state: { state: string; answer?: unknown }
}

export async function readJournal(): Promise<RawEntry[]> {
  const names = (await indexedDB.databases()).map((database) => database.name)
  if (!names.includes('fortymm-journal')) return []
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('fortymm-journal')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    if (!database.objectStoreNames.contains('records')) return []
    const entries = await new Promise<RawEntry[]>((resolve, reject) => {
      const request = database.transaction('records', 'readonly').objectStore('records').getAll()
      request.onsuccess = () => resolve(request.result as RawEntry[])
      request.onerror = () => reject(request.error)
    })
    return entries.sort((a, b) => a.order - b.order)
  } finally {
    database.close()
  }
}
