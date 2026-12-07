import { expect, test, type Browser } from '@playwright/test'
import { JournalPage, serveHarness, type StoredEntry } from './journal.page.ts'
import { recordsForThisBuild, seeded, type HexRecord } from './journal-records.ts'

// The journal's saves killed part way, in a real browser (design 5.5, "Crash at every step of
// commit"): a tab saves 60 records one after another, and its renderer process is killed at a
// moment chosen from the run's seed, so the kill lands before a write, during one, or after one
// but before the tab is told. The journal must then hold each record whole or not at all, and
// every save the tab was told succeeded. These are the only tests where a write can really be
// lost: the unit tests' IndexedDB is in memory.

// Where the kill landed, as far as the reports that reached the test tell: for the report only.
function where(attempted: number, started: number, stored: number, reported: number): string {
  const counts = `${started} started, ${stored} stored, ${reported} reported done`
  if (stored === attempted) return `after every save (${counts})`
  if (stored > reported) return `after a write, before the tab was told (${counts})`
  if (started > stored) return `during a save, before or during its write (${counts})`
  return `between saves (${counts})`
}

type Outcome = {
  attempted: HexRecord[]
  stored: StoredEntry[]
  reported: string[]
}

async function crashWhileSaving(browser: Browser, seed: number): Promise<Outcome> {
  const random = seeded(seed)
  const context = await browser.newContext()
  try {
    await serveHarness(context)
    const saving = await JournalPage.open(context)
    // 60 different records, in an order the seed picks.
    const attempted = [...recordsForThisBuild]
      .map((record) => ({ record, key: random() }))
      .sort((a, b) => a.key - b.key)
      .slice(0, 60)
      .map(({ record }) => record)
    await saving.startSaving(attempted)
    await saving.findReported(1 + Math.floor(random() * 10))
    await new Promise((resolve) => setTimeout(resolve, Math.floor(random() * 15)))
    await saving.crash()
    const reported = [...saving.reported]
    const started = saving.started.length
    const reader = await JournalPage.open(context)
    const stored = await reader.readJournal()
    console.log(`kill run ${seed}: ${where(attempted.length, started, stored.length, reported.length)}`)
    return { attempted, stored, reported }
  } finally {
    await context.close()
  }
}

for (let seed = 1; seed <= 25; seed++) {
  test.describe(`a tab killed while saving, run ${seed}`, () => {
    test.describe.configure({ mode: 'serial' })
    let outcome: Outcome

    test.beforeAll(async ({ browser }) => {
      outcome = await crashWhileSaving(browser, seed)
    })

    test('every save reported done is in the journal', () => {
      const stored = new Set(outcome.stored.map((entry) => entry.id))
      expect(outcome.reported.filter((id) => !stored.has(id))).toEqual([])
    })

    test('every stored record is whole: the bytes saved, held', () => {
      const saved = new Map(outcome.attempted.map((record) => [record.id, record]))
      const notWhole = outcome.stored.filter((entry) => {
        const record = saved.get(entry.id)
        return (
          record === undefined ||
          record.body !== entry.body ||
          record.signature !== entry.signature ||
          entry.state !== 'held'
        )
      })
      expect(notWhole).toEqual([])
    })

    test('the journal is the saves in order, up to where the kill stopped them', () => {
      const ids = outcome.stored.map((entry) => [entry.id, entry.order])
      const expected = outcome.attempted.slice(0, ids.length).map((record, i) => [record.id, i + 1])
      expect(ids).toEqual(expected)
    })
  })
}
