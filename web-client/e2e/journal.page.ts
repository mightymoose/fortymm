import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { BrowserContext, Page } from '@playwright/test'
import { harnessDirectory } from './journal-harness/build.ts'
import type { HexRecord } from './journal-records.ts'

// One tab of the journal harness (e2e/journal-harness/), on the app's origin, so it shares the
// app's IndexedDB and Web Locks: what it saves goes into the same journal the app will use.

const types: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
}

// A stored entry as the browser holds it, its bytes as hex.
// What e2e/journal-harness/main.ts puts on the page.
type Harness = {
  journalHarness: {
    append: (
      body: string,
      signature: string,
    ) => Promise<{ ok: true; outcome: string; id: string } | { ok: false; reason: string }>
    launch: () => Promise<{ key: string; hello: string }>
    sync: (hangAt?: string, tellAt?: string) => Promise<SyncResult>
    username: () => Promise<string | undefined>
    saveAndSync: (
      body: string,
      signature: string,
    ) => Promise<{ ok: true; outcome: string; id: string } | { ok: false; reason: string }>
    requestSync: () => void
    followTriggers: () => void
    settle: () => Promise<void>
  }
}

// What src/journal/sync.ts's syncCycle gives, as far as the tests read it.
export type SyncResult = {
  sync: string
  reason?: string
  sent?: number
  acknowledged?: number
  epoch?: number
  pull?: { pull: string; reason?: string; epoch?: number; previous?: number; returned?: number }
}

// The points src/journal/sync.ts's syncCycle can stop at.
export type SyncStep = 'locked' | 'batched' | 'replied' | 'sent' | 'pulled'

// The journal's epoch (null: none heard) and its list of records whose answer could not be used.
export type JournalMeta = { epoch: number | null; unusable: string[] }

export type StoredEntry = { id: string; order: number; body: string; signature: string; state: string }

// Serves the built harness under /journal-harness/ for every tab of `context`. Once per context.
export async function serveHarness(context: BrowserContext) {
  await context.route('**/journal-harness/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/journal-harness\//, '')
    const file = join(harnessDirectory, path)
    await route.fulfill({
      body: await readFile(file),
      contentType: types[extname(file)] ?? 'application/octet-stream',
    })
  })
}

// A new tab of `context`, or an error once `timeout` milliseconds have passed (0: no limit). Right
// after a renderer is killed, the browser can take a new tab and never finish making it; a tab
// that arrives after the limit is closed.
async function newPage(context: BrowserContext, timeout: number): Promise<Page> {
  if (timeout === 0) return context.newPage()
  const opening = context.newPage()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void opening.then((page) => page.close()).catch(() => {})
      reject(new Error(`no new tab within ${timeout} ms`))
    }, timeout)
  })
  try {
    return await Promise.race([opening, late])
  } finally {
    clearTimeout(timer)
  }
}

export class JournalPage {
  readonly page: Page
  // The ids whose save the page reported done, and the ids whose save it started, as the reports
  // arrive. A report sent just before a kill can be lost, so these are for describing a run, and
  // a test may rely only on what they do hold.
  readonly reported: string[] = []
  readonly started: string[] = []
  // Whether the tab has stopped at the step hangAt set.
  hung = false

  private constructor(page: Page) {
    this.page = page
  }

  // A new tab of `context` (served by serveHarness) with the harness loaded.
  // `timeout` limits how long the page may take to load, in milliseconds (none by default).
  static async open(context: BrowserContext, timeout = 0): Promise<JournalPage> {
    const journal = new JournalPage(await newPage(context, timeout))
    try {
      return await journal.load(timeout)
    } catch (error) {
      await journal.page.close().catch(() => {})
      throw error
    }
  }

  private async load(timeout: number): Promise<JournalPage> {
    await this.page.exposeBinding('reportSaved', (_source, id: string) => {
      this.reported.push(id)
    })
    await this.page.exposeBinding('reportStarted', (_source, id: string) => {
      this.started.push(id)
    })
    await this.page.exposeBinding('reportHung', () => {
      this.hung = true
    })
    await this.page.goto('/journal-harness/index.html', { timeout })
    await this.page.waitForSelector('body[data-ready="true"]', { state: 'attached', timeout })
    return this
  }

  // Saves `records` one after another, and resolves once every save has. Gives the outcomes.
  async saveAll(records: HexRecord[]): Promise<string[]> {
    return this.page.evaluate(async (records) => {
      const outcomes: string[] = []
      for (const record of records) {
        const result = await (window as unknown as Harness).journalHarness.append(record.body, record.signature)
        outcomes.push(result.ok ? result.outcome : result.reason)
      }
      return outcomes
    }, records)
  }

  // Starts saving `records` one after another and returns at once. Each save is reported to the
  // test as it starts (`started`) and, once it resolved done, as done (`reported`). The reports
  // are not waited for, so the saves run back to back.
  async startSaving(records: HexRecord[]) {
    await this.page.evaluate((records) => {
      const tell = window as unknown as {
        reportSaved: (id: string) => Promise<void>
        reportStarted: (id: string) => Promise<void>
      }
      void (async () => {
        for (const record of records) {
          void tell.reportStarted(record.id)
          const result = await (window as unknown as Harness).journalHarness.append(
            record.body,
            record.signature,
          )
          if (result.ok) void tell.reportSaved(result.id)
        }
      })()
    }, records)
  }

  // Lands as the app does (src/journal/hello.ts): the device key and the hello. Gives the key's
  // outcome and the hello's.
  async launch(): Promise<{ key: string; hello: string }> {
    return this.page.evaluate(() => (window as unknown as Harness).journalHarness.launch())
  }

  // Starts landing and returns at once (for a launch that will hang).
  async startLaunch() {
    await this.page.evaluate(() => {
      void (window as unknown as Harness).journalHarness.launch()
    })
  }

  // How many device keys are kept, read straight from IndexedDB.
  async countKeys(): Promise<number> {
    return this.page.evaluate(async () => {
      const names = (await indexedDB.databases()).map((database) => database.name)
      if (!names.includes('fortymm-device-key')) return 0
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('fortymm-device-key')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const count = await new Promise<number>((resolve, reject) => {
        const request = database.transaction('keys', 'readonly').objectStore('keys').count()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      database.close()
      return count
    })
  }

  // Waits until the tab has stopped at the step hangAt set.
  async findHung() {
    while (!this.hung) await new Promise((resolve) => setTimeout(resolve, 1))
  }

  // Waits until at least `count` saves have been reported done.
  async findReported(count: number) {
    while (this.reported.length < count) await new Promise((resolve) => setTimeout(resolve, 1))
  }

  // Before open: makes the tab stop dead at `step` of the next save after armHang() is called,
  // looping for ever where it stands, so a kill lands exactly there. At `signed`, the device key
  // has signed a new record but nothing is written. At `write`, the entry has
  // been handed to IndexedDB but the transaction cannot commit (the page never returns to its
  // event loop). At `after-write`, the transaction has completed, but the save is not told.
  static async hangAt(context: BrowserContext, step: 'signed' | 'write' | 'after-write') {
    await context.addInitScript((step) => {
      const page = window as unknown as { hangArmed?: boolean }
      const stop = () => {
        // Tells the test it is about to stop (the message leaves before the loop starts).
        void (window as unknown as { reportHung: () => Promise<void> }).reportHung()
        for (;;) {
          // Never returns: the tab is frozen here until it is killed.
        }
      }
      if (step === 'signed') {
        // Once the device key has signed, before anything is written.
        const sign = SubtleCrypto.prototype.sign
        SubtleCrypto.prototype.sign = async function (...args) {
          const signature = await sign.apply(this, args)
          if (page.hangArmed) stop()
          return signature
        }
      } else if (step === 'write') {
        const add = IDBObjectStore.prototype.add
        IDBObjectStore.prototype.add = function (...args) {
          const request = add.apply(this, args)
          if (page.hangArmed && this.name === 'records') stop()
          return request
        }
      } else {
        const transaction = IDBDatabase.prototype.transaction
        IDBDatabase.prototype.transaction = function (
          this: IDBDatabase,
          ...args: Parameters<IDBDatabase['transaction']>
        ) {
          const opened = transaction.apply(this, args)
          // Added before the code under test sets oncomplete, so this runs first.
          if (args[1] === 'readwrite' && page.hangArmed) {
            opened.addEventListener('complete', () => {
              if ([...opened.objectStoreNames].includes('records')) stop()
            })
          }
          return opened
        } as IDBDatabase['transaction']
      }
    }, step)
  }

  // Arms the hang set by hangAt: the next save stops there.
  async armHang() {
    await this.page.evaluate(() => {
      ;(window as unknown as { hangArmed?: boolean }).hangArmed = true
    })
  }

  // Kills the tab's renderer process, as the operating system or a browser crash would.
  async crash() {
    const session = await this.page.context().newCDPSession(this.page)
    const crashed = this.page.waitForEvent('crash')
    session.send('Page.crash').catch(() => {})
    await crashed
  }

  // Every entry of the journal, read straight from IndexedDB, in journal order.
  async readJournal(): Promise<StoredEntry[]> {
    return this.page.evaluate(async () => {
      const hex = (bytes: Uint8Array) =>
        Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
      const names = (await indexedDB.databases()).map((database) => database.name)
      if (!names.includes('fortymm-journal')) return []
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('fortymm-journal')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const entries = await new Promise<
        { id: string; order: number; body: Uint8Array; signature: Uint8Array; state: { state: string } }[]
      >((resolve, reject) => {
        const request = database.transaction('records', 'readonly').objectStore('records').getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      database.close()
      return entries
        .sort((a, b) => a.order - b.order)
        .map((e) => ({
          id: e.id,
          order: e.order,
          body: hex(e.body),
          signature: hex(e.signature),
          state: e.state.state,
        }))
    })
  }

  // Runs one sync cycle (src/journal/sync.ts) and gives its result.
  async sync(): Promise<SyncResult> {
    return this.page.evaluate(() => (window as unknown as Harness).journalHarness.sync())
  }

  // Starts a sync cycle that stops dead at `step` (see e2e/journal-harness/main.ts), and returns at
  // once. Pass no step for a cycle that runs through. With `tellAt`, `hung` is set once the cycle
  // reaches that step, and the cycle goes on.
  async startSync(step?: SyncStep, tellAt?: SyncStep) {
    await this.page.evaluate(
      ({ step, tellAt }) => {
        void (window as unknown as Harness).journalHarness.sync(step, tellAt)
      },
      { step, tellAt },
    )
  }

  // Saves `records` one after another as features do (src/journal/sync-triggers.ts's
  // appendAndSync), each asking for a run once it is new. Resolves once every save has, not the
  // runs (see settle). Gives the outcomes.
  async saveAndSync(records: HexRecord[]): Promise<string[]> {
    return this.page.evaluate(async (records) => {
      const outcomes: string[] = []
      for (const record of records) {
        const result = await (window as unknown as Harness).journalHarness.saveAndSync(
          record.body,
          record.signature,
        )
        outcomes.push(result.ok ? result.outcome : result.reason)
      }
      return outcomes
    }, records)
  }

  // Asks the page's sync runs for a run, as a trigger does, and returns at once.
  async requestSync() {
    await this.page.evaluate(() => (window as unknown as Harness).journalHarness.requestSync())
  }

  // Follows the browser's online and visible events, as the app does.
  async followTriggers() {
    await this.page.evaluate(() => (window as unknown as Harness).journalHarness.followTriggers())
  }

  // Fires the browser's `online` event and a `visibilitychange` (the tab stays visible) at the page.
  async fireOnlineAndVisible() {
    await this.page.evaluate(() => {
      window.dispatchEvent(new Event('online'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }

  // Resolves once every run asked for so far has ended.
  async settle() {
    await this.page.evaluate(() => (window as unknown as Harness).journalHarness.settle())
  }

  // This device's provisional username (src/device/whoami.ts).
  async username(): Promise<string | undefined> {
    return this.page.evaluate(() => (window as unknown as Harness).journalHarness.username())
  }

  // The journal's epoch and list, read straight from IndexedDB.
  async readMeta(): Promise<JournalMeta> {
    return this.page.evaluate(async () => {
      // Opening an absent database would make an empty one the journal could not then upgrade.
      const names = (await indexedDB.databases()).map((database) => database.name)
      if (!names.includes('fortymm-journal')) return { epoch: null, unusable: [] }
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('fortymm-journal')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      try {
        if (!database.objectStoreNames.contains('meta')) return { epoch: null, unusable: [] }
        return await new Promise<JournalMeta>((resolve, reject) => {
          const transaction = database.transaction('meta', 'readonly')
          const epoch = transaction.objectStore('meta').get('epoch')
          const unusable = transaction.objectStore('meta').get('unusable')
          transaction.oncomplete = () =>
            resolve({ epoch: epoch.result as number | null, unusable: unusable.result as string[] })
          transaction.onerror = () => reject(transaction.error)
        })
      } finally {
        database.close()
      }
    })
  }

  async close() {
    await this.page.close()
  }
}
