import { expect, test, type Browser, type BrowserContext, type BrowserServer, type LaunchOptions } from '@playwright/test'
import { killRenderers, reaped } from './kill-renderers.ts'
import { JournalPage, serveHarness, type StoredEntry } from './journal.page.ts'
import { recordsForThisBuild, seeded, type HexRecord } from './journal-records.ts'

// A tab killed at an exact step of a save, in a real browser (design 5.5, "Crash at every step
// of commit"), where journal-kill.spec.ts kills at random moments. The tab first saves a few
// records normally, then stops dead at the step and is killed there:
// - during the write: the entry was handed to IndexedDB, but its transaction had not committed.
//   The record must be absent, and the tab never told it was saved;
// - after the write, before the tab is told: the transaction completed. The record must be there
//   whole, though the tab was never told.
// (A kill after signing, before any write, comes with signing in slice 2.)

type Outcome = { before: HexRecord[]; target: HexRecord; stored: StoredEntry[]; reported: string[] }

type Launch = {
  playwright: {
    chromium: {
      launchServer(options: LaunchOptions): Promise<BrowserServer>
      connect(wsEndpoint: string): Promise<Browser>
    }
  }
  launchOptions: LaunchOptions
  channel?: string
}

async function killAt(
  { playwright, launchOptions, channel }: Launch,
  step: 'write' | 'after-write',
  seed: number,
): Promise<Outcome> {
  const random = seeded(seed)
  const shuffled = [...recordsForThisBuild]
    .map((record) => ({ record, key: random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ record }) => record)
  const before = shuffled.slice(0, 1 + (seed % 5))
  const target = shuffled[before.length]
  // A browser of its own, so its renderers are this run's alone.
  const server = await playwright.chromium.launchServer({ ...launchOptions, channel })
  const browser = await playwright.chromium.connect(server.wsEndpoint())
  const context = await browser.newContext()
  try {
    await serveHarness(context)
    await JournalPage.hangAt(context, step)
    const tab = await JournalPage.open(context)
    await tab.saveAll(before)
    await tab.armHang()
    await tab.startSaving([target])
    await tab.findHung()
    // The tab reports a crash, or closes: either way its renderer is gone.
    const crashed = new Promise((gone) => {
      tab.page.once('crash', gone)
      tab.page.once('close', gone)
    })
    const killed = killRenderers(server)
    if (killed.length === 0) throw new Error('no renderer to kill')
    await crashed
    // The tab's crash says only that its own renderer is gone. Wait for the others killed too,
    // or the tab opened next can be handed a dead one and never open.
    if (!(await reaped(killed))) throw new Error('the browser did not reap the killed renderers')
    const reported = [...tab.reported]
    const stored = await (await openAfterKill(context)).readJournal()
    return { before, target, stored, reported }
  } finally {
    await browser.close()
    await server.close()
  }
}

// A new tab once the killed renderer is gone. Right after a kill the browser can still hand a new
// tab to the dying process, which then reports a crash too; try again until a tab opens.
async function openAfterKill(context: BrowserContext): Promise<JournalPage> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await JournalPage.open(context, 5000)
    } catch (error) {
      // A backstop: with reaped() waited for, a tab should always open first time.
      console.log(`backstop: no tab after a kill, attempt ${attempt}: ${String(error)}`)
      if (attempt === 10) throw error
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
}

function whole(stored: StoredEntry[], record: HexRecord): boolean {
  return stored.some(
    (entry) =>
      entry.id === record.id &&
      entry.body === record.body &&
      entry.signature === record.signature &&
      entry.state === 'held',
  )
}

for (let seed = 1; seed <= 20; seed++) {
  test.describe(`a tab killed during the write, run ${seed}`, () => {
    test.describe.configure({ mode: 'serial' })
    let outcome: Outcome
    test.beforeAll(async ({ playwright, launchOptions, channel }) => {
      outcome = await killAt({ playwright, launchOptions, channel }, 'write', seed)
    })

    test('the record being written is not in the journal', () => {
      expect(outcome.stored.map((entry) => entry.id)).not.toContain(outcome.target.id)
    })

    test('the records saved before it are there, whole', () => {
      expect(outcome.before.filter((record) => !whole(outcome.stored, record))).toEqual([])
    })

    test('the tab was never told the record was saved', () => {
      expect(outcome.reported).not.toContain(outcome.target.id)
    })
  })

  test.describe(`a tab killed after the write, before it is told, run ${seed}`, () => {
    test.describe.configure({ mode: 'serial' })
    let outcome: Outcome
    test.beforeAll(async ({ playwright, launchOptions, channel }) => {
      outcome = await killAt({ playwright, launchOptions, channel }, 'after-write', seed)
    })

    test('the record is in the journal, whole', () => {
      expect(whole(outcome.stored, outcome.target)).toBe(true)
    })

    test('the tab was never told the record was saved', () => {
      expect(outcome.reported).not.toContain(outcome.target.id)
    })
  })
}

// The first launch (src/journal/hello.ts) killed once its hello is signed, before anything is
// written (design 5.5, "after signing"). The tab first saves a few records; then it lands, and
// stops dead once the device key has signed the hello.
type LaunchOutcome = {
  before: HexRecord[]
  storedAfterKill: StoredEntry[]
  keysAfterKill: number
  next: { key: string; hello: string }
  storedAfterNext: StoredEntry[]
}

async function killLaunchAfterSigning(
  { playwright, launchOptions, channel }: Launch,
  seed: number,
): Promise<LaunchOutcome> {
  const random = seeded(seed)
  const before = [...recordsForThisBuild]
    .map((record) => ({ record, key: random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ record }) => record)
    .slice(0, 1 + (seed % 5))
  const server = await playwright.chromium.launchServer({ ...launchOptions, channel })
  const browser = await playwright.chromium.connect(server.wsEndpoint())
  const context = await browser.newContext()
  try {
    await serveHarness(context)
    await JournalPage.hangAt(context, 'signed')
    const tab = await JournalPage.open(context)
    await tab.saveAll(before)
    await tab.armHang()
    await tab.startLaunch()
    await tab.findHung()
    const crashed = new Promise((gone) => {
      tab.page.once('crash', gone)
      tab.page.once('close', gone)
    })
    const killed = killRenderers(server)
    if (killed.length === 0) throw new Error('no renderer to kill')
    await crashed
    if (!(await reaped(killed))) throw new Error('the browser did not reap the killed renderers')
    const after = await openAfterKill(context)
    const storedAfterKill = await after.readJournal()
    const keysAfterKill = await after.countKeys()
    const next = await after.launch()
    const storedAfterNext = await after.readJournal()
    return { before, storedAfterKill, keysAfterKill, next, storedAfterNext }
  } finally {
    await browser.close()
    await server.close()
  }
}

for (let seed = 1; seed <= 20; seed++) {
  test.describe(`a first launch killed after signing its hello, run ${seed}`, () => {
    test.describe.configure({ mode: 'serial' })
    let outcome: LaunchOutcome
    test.beforeAll(async ({ playwright, launchOptions, channel }) => {
      outcome = await killLaunchAfterSigning({ playwright, launchOptions, channel }, seed)
    })

    test('leaves the device key kept', () => {
      expect(outcome.keysAfterKill).toBe(1)
    })

    test('is followed by a launch that saves the hello', () => {
      expect(outcome.next).toEqual({ key: 'kept', hello: 'saved' })
    })

    test('is followed by a launch that adds one entry, after the rest', () => {
      expect(outcome.storedAfterNext.slice(0, -1)).toEqual(outcome.storedAfterKill)
    })
  })
}
