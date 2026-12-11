import type { Page } from '@playwright/test'

// What a page load does for the device (src/device/land.ts), seen from the browser: the User
// Timing marks the app sets, the key as kept in IndexedDB, and the journal's length.

// The marks' names and the key's place, as in src/device/land.ts and src/device/device-key.ts.
const deviceKeyMark = 'fortymm:device-key'
const helloMark = 'fortymm:hello'
const persistStorageMark = 'fortymm:persist-storage'
const syncMark = 'fortymm:sync'
const keyDatabase = 'fortymm-device-key'
const keyStore = 'keys'
const keyEntry = 'signing'

export type DeviceKeyMark =
  | { ok: true; outcome: 'made' | 'kept' }
  | { ok: false; reason: string }

export type HelloMark = { hello: 'saved'; id: string } | { hello: 'already-saved' } | { hello: 'failed'; reason: string }

// What src/journal/sync.ts's syncCycle gave, as far as the tests read it.
export type SyncMark = {
  sync: string
  reason?: string
  sent?: number
  acknowledged?: number
  returned?: number
  epoch?: number
  pull?: { pull: string; reason?: string; epoch?: number; previous?: number; returned?: number }
}

export type SigningKey = {
  // Whether script can export the private half: it must not.
  privateKeyExtractable: boolean
  // The public half, exported raw (uncompressed, 65 bytes), in hex.
  publicKey: string
}

export class DevicePage {
  private readonly page: Page

  constructor(page: Page) {
    this.page = page
  }

  async goto() {
    await this.page.goto('/')
  }

  async reload() {
    await this.page.reload()
  }

  // Before goto: the browser has no Web Locks.
  async withoutWebLocks() {
    await this.page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined })
    })
  }

  // Before goto: every write to the journal's records fails for lack of space, as on a full disk.
  async withFullJournal() {
    await this.page.addInitScript(() => {
      const add = IDBObjectStore.prototype.add
      IDBObjectStore.prototype.add = function (...args) {
        const request = add.apply(this, args)
        if (this.name === 'records') {
          const full = new DOMException('No space left', 'QuotaExceededError')
          Object.defineProperty(this.transaction, 'error', { get: () => full })
          this.transaction.abort()
        }
        return request
      }
    })
  }

  // Before goto: every pull (GET /api/v1/pull) is held back from the api until the function this
  // returns is called, so a sync cycle goes on until then. Pulls after that go straight through.
  async withHeldPulls(): Promise<() => void> {
    let release!: () => void
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    await this.page.route('**/api/v1/pull', async (route) => {
      await released
      await route.continue()
    })
    return release
  }

  // Before goto: the core's .wasm never loads.
  async withoutCore() {
    await this.page.route('**/*.wasm', (route) => route.abort())
  }

  // Before goto: counts every call the app makes to navigator.storage.persist().
  async countPersistRequests() {
    await this.page.addInitScript(() => {
      const storage = navigator.storage
      const persist = storage.persist.bind(storage)
      const counted = window as unknown as { persistRequests: number }
      counted.persistRequests = 0
      storage.persist = () => {
        counted.persistRequests += 1
        return persist()
      }
    })
  }

  // The device key's outcome on this page load, once it has settled.
  async findDeviceKeyMark(): Promise<DeviceKeyMark> {
    return (await this.findMark(deviceKeyMark)) as DeviceKeyMark
  }

  // The hello's outcome on this page load, once it has settled.
  async findHelloMark(): Promise<HelloMark> {
    return (await this.findMark(helloMark)) as HelloMark
  }

  // The sync cycle's outcome on this page load, once it has settled.
  async findSyncMark(): Promise<SyncMark> {
    return (await this.findMark(syncMark)) as SyncMark
  }

  // The results of this page load's first `count` sync cycles, once that many have settled (the
  // first is the one at start; src/device/device-sync.ts marks every cycle).
  async findSyncMarks(count: number): Promise<SyncMark[]> {
    const handle = await this.page.waitForFunction(
      ({ name, count }) => {
        const marks = performance.getEntriesByName(name, 'mark') as PerformanceMark[]
        return marks.length >= count ? marks.slice(0, count).map((mark) => mark.detail) : undefined
      },
      { name: syncMark, count },
    )
    try {
      return (await handle.jsonValue()) as SyncMark[]
    } finally {
      await handle.dispose()
    }
  }

  // Takes the browser offline and back online, as a lost connection does: the browser fires the
  // page's offline and online events.
  async goOfflineAndOnline() {
    await this.goOffline()
    await this.goOnline()
  }

  // Takes the browser offline: the browser fires the page's offline event.
  async goOffline() {
    await this.page.context().setOffline(true)
  }

  // Brings the browser back online: the browser fires the page's online event.
  async goOnline() {
    await this.page.context().setOffline(false)
  }

  // Leaves a mark on this page load's window, which a reload or a navigation would clear.
  async markThisLoad() {
    await this.page.evaluate(() => {
      ;(window as unknown as { loadMarked?: boolean }).loadMarked = true
    })
  }

  // Whether the page is still the load markThisLoad marked.
  async isSameLoad(): Promise<boolean> {
    return this.page.evaluate(() => (window as unknown as { loadMarked?: boolean }).loadMarked === true)
  }

  // Hides the tab and shows it again. Faked: headless Chromium keeps every page visible, whether
  // another tab is brought to the front or the window is minimized through the DevTools protocol
  // (both tried). So the page's document.visibilityState is set by hand, to "hidden" and then
  // "visible", with the browser's visibilitychange event fired at each, as a real switch does.
  async hideAndShow() {
    await this.page.evaluate(() => {
      for (const state of ['hidden', 'visible'] as const) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
        document.dispatchEvent(new Event('visibilitychange'))
      }
    })
  }

  // Each entry's state, in journal order, once this page load's first `cycles` sync cycles have
  // settled (one by default: the one at start).
  async findJournalStates(cycles = 1): Promise<string[]> {
    await this.findSyncMarks(cycles)
    return this.page.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('fortymm-journal')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const entries = await new Promise<{ order: number; state: { state: string } }[]>(
        (resolve, reject) => {
          const request = database.transaction('records', 'readonly').objectStore('records').getAll()
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        },
      )
      database.close()
      return entries.sort((a, b) => a.order - b.order).map((entry) => entry.state.state)
    })
  }

  // How many entries the journal holds, once this page load's hello step has settled.
  async findJournalLength(): Promise<number> {
    await this.findMark(helloMark)
    return this.page.evaluate(async () => {
      const names = (await indexedDB.databases()).map((database) => database.name)
      if (!names.includes('fortymm-journal')) return 0
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('fortymm-journal')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const count = await new Promise<number>((resolve, reject) => {
        const request = database.transaction('records', 'readonly').objectStore('records').count()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      database.close()
      return count
    })
  }

  // The kept key, once this page load's key step has settled.
  async findSigningKey(): Promise<SigningKey> {
    await this.findMark(deviceKeyMark)
    return this.page.evaluate(
      async ({ keyDatabase, keyStore, keyEntry }) => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(keyDatabase)
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        const pair = await new Promise<{ privateKey: CryptoKey; publicKey: CryptoKey }>(
          (resolve, reject) => {
            const request = database
              .transaction(keyStore, 'readonly')
              .objectStore(keyStore)
              .get(keyEntry)
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
          },
        )
        database.close()
        const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
        return {
          privateKeyExtractable: pair.privateKey.extractable,
          publicKey: Array.from(raw, (byte) => byte.toString(16).padStart(2, '0')).join(''),
        }
      },
      { keyDatabase, keyStore, keyEntry },
    )
  }

  // How many times this page load asked for persistent storage (see countPersistRequests), once
  // the persist step has settled.
  async findPersistRequests(): Promise<number> {
    await this.findMark(persistStorageMark)
    return this.page.evaluate(() => (window as unknown as { persistRequests: number }).persistRequests)
  }

  // The detail of this page load's mark of that name, once it is set. Every detail the app sets
  // is truthy (an object or a non-empty string), so waiting for it waits for the mark.
  private async findMark(name: string): Promise<unknown> {
    const handle = await this.page.waitForFunction(
      (name) => (performance.getEntriesByName(name, 'mark')[0] as PerformanceMark | undefined)?.detail,
      name,
    )
    try {
      return await handle.jsonValue()
    } finally {
      await handle.dispose()
    }
  }
}
