import { expect, test, type Page } from '@playwright/test'
import { AppLayoutPage } from './app-layout.page.ts'
import { DevicePage, type SyncMark } from './device.page.ts'
import { countPlayersNamed } from './players-api.ts'
import { raiseEpoch } from './server-epoch.ts'

// A device with nothing to send hears that the server's epoch went up, returns its records to
// held and sends them again, in the same run and with no reload (design 5, "A new epoch";
// src/journal/sync-triggers.ts), in the real app against the real api. Each test is a new device:
// it lands, and the run at start gets its hello acknowledged. Then the server's epoch is raised for
// real, in the database, as an operator does after a restore (server-epoch.ts), and the browser
// goes offline and back online, which asks for one run. That run must make two cycles:
// - the first has nothing to send, and its pull hears the new epoch and returns the hello to held;
// - the second, because the first returned a record, sends the hello with the new epoch, and the
//   server acknowledges it.
// The page is never reloaded, and nothing else asks for a run.
//
// These raise the dev database's epoch, so they run only in the `epoch` project, one at a time,
// after everything else (playwright.config.ts).

const runs = 20

type Outcome = {
  raisedTo: number
  // The run's two cycles, and the journal's states once they have settled.
  heard: SyncMark
  resent: SyncMark
  states: string[]
  sameLoad: boolean
  username: string
}

async function raisedWhileLanded(page: Page): Promise<Outcome> {
  const device = new DevicePage(page)
  await device.goto()
  const landed = await device.findSyncMark()
  if (landed.sync !== 'applied' || landed.acknowledged !== 1) {
    throw new Error(`the run at start gave ${JSON.stringify(landed)}`)
  }
  const username = await new AppLayoutPage(page).findUsername()
  await device.markThisLoad()
  const raisedTo = await raiseEpoch()
  await device.goOfflineAndOnline()
  const [, heard, resent] = await device.findSyncMarks(3)
  return {
    raisedTo,
    heard,
    resent,
    states: await device.findJournalStates(3),
    sameLoad: await device.isSameLoad(),
    username,
  }
}

for (let run = 1; run <= runs; run++) {
  test(`after a raise, the run's first cycle has nothing to send and its pull returns the hello to held, run ${run}`, async ({ page }) => {
    const outcome = await raisedWhileLanded(page)
    expect(outcome.heard).toMatchObject({
      sync: 'nothing-to-send',
      pull: { pull: 'new-epoch', epoch: outcome.raisedTo, returned: 1 },
    })
  })

  test(`after a raise, the same run's next cycle sends the hello with the new epoch and has it acknowledged, run ${run}`, async ({ page }) => {
    const outcome = await raisedWhileLanded(page)
    expect(outcome.resent).toMatchObject({ sync: 'applied', sent: 1, acknowledged: 1, epoch: outcome.raisedTo })
  })

  test(`after a raise, the run ends with the hello acknowledged, run ${run}`, async ({ page }) => {
    const outcome = await raisedWhileLanded(page)
    expect(outcome.states).toEqual(['acknowledged'])
  })

  test(`after a raise, the page was never reloaded, run ${run}`, async ({ page }) => {
    const outcome = await raisedWhileLanded(page)
    expect(outcome.sameLoad).toBe(true)
  })

  test(`after a raise, the api lists the device's player once, run ${run}`, async ({ page }) => {
    const outcome = await raisedWhileLanded(page)
    expect(await countPlayersNamed(page.request, outcome.username)).toBe(1)
  })
}
