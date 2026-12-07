import { expect, test } from '@playwright/test'
import { JournalPage, serveHarness } from './journal.page.ts'
import { draw, seeded } from './journal-records.ts'

// Many tabs saving at once in a real browser (design 5.5, "Many contexts"): five tabs of one
// device each save 12 records drawn from the same 20, so they often save the same record at the
// same moment. The journal must end with exactly the union of what they saved, each record once,
// in places 1 to n.

for (let seed = 1; seed <= 20; seed++) {
  test.describe(`five tabs saving at once, run ${seed}`, () => {
    test.describe.configure({ mode: 'serial' })
    let union: string[]
    let stored: { id: string; order: number }[]

    test.beforeAll(async ({ browser }) => {
      const random = seeded(seed)
      const context = await browser.newContext()
      try {
        await serveHarness(context)
        const tabs = await Promise.all(Array.from({ length: 5 }, () => JournalPage.open(context)))
        const saves = tabs.map(() => draw(random, 12, 20))
        await Promise.all(tabs.map((tab, i) => tab.saveAll(saves[i])))
        union = [...new Set(saves.flat().map((record) => record.id))].sort()
        stored = await tabs[0].readJournal()
      } finally {
        await context.close()
      }
    })

    test('the journal holds exactly the union of what the tabs saved', () => {
      expect(stored.map((entry) => entry.id).sort()).toEqual(union)
    })

    test('its entries are in places 1 to n', () => {
      expect(stored.map((entry) => entry.order)).toEqual(stored.map((_, i) => i + 1))
    })
  })
}
