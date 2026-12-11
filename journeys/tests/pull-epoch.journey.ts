import { expect, test, type Page } from '@playwright/test'
import { AppLayoutPage, DevicePage, type SyncMark } from '../../web-client/e2e/pages.ts'
import { raiseEpoch } from '../server-epoch.ts'

// A restore while a device is offline (design 5, "A new epoch"), across the whole stack: the built
// web client on nginx, with its service worker, the api and the core. A new device lands, and the
// run at start gets its hello acknowledged. The browser goes offline; the server's epoch is raised
// for real, in the database, as an operator does after a restore (server-epoch.ts); the browser
// comes back online, which asks for one run. That run's first cycle has nothing to send, and its
// pull hears the new epoch and returns the hello to held; because it returned a record, the same
// run's next cycle sends the hello with the new epoch and the server acknowledges it. The page is
// never reloaded.
//
// These raise the dev database's epoch, so they run only in the `epoch` project, one at a time,
// after everything else (playwright.config.ts).

const runs = 20

type Outcome = {
  raisedTo: number
  heard: SyncMark
  resent: SyncMark
  states: string[]
  sameLoad: boolean
}

async function raisedWhileOffline(page: Page): Promise<Outcome> {
  const device = new DevicePage(page)
  await device.goto()
  const landed = await device.findSyncMark()
  if (landed.sync !== 'applied' || landed.acknowledged !== 1) {
    throw new Error(`the run at start gave ${JSON.stringify(landed)}`)
  }
  await new AppLayoutPage(page).findUsername()
  await device.markThisLoad()
  await device.goOffline()
  const raisedTo = await raiseEpoch()
  await device.goOnline()
  const [, heard, resent] = await device.findSyncMarks(3)
  return {
    raisedTo,
    heard,
    resent,
    states: await device.findJournalStates(3),
    sameLoad: await device.isSameLoad(),
  }
}

for (let run = 1; run <= runs; run++) {
  test(`back online after a restore, the run's first cycle hears the new epoch and returns the hello to held, run ${run}`, async ({ page }) => {
    const outcome = await raisedWhileOffline(page)
    expect(outcome.heard).toMatchObject({
      sync: 'nothing-to-send',
      pull: { pull: 'new-epoch', epoch: outcome.raisedTo, returned: 1 },
    })
  })

  test(`back online after a restore, the same run sends the hello with the new epoch and has it acknowledged, run ${run}`, async ({ page }) => {
    const outcome = await raisedWhileOffline(page)
    expect(outcome.resent).toMatchObject({ sync: 'applied', sent: 1, acknowledged: 1, epoch: outcome.raisedTo })
  })

  test(`back online after a restore, the hello ends acknowledged, run ${run}`, async ({ page }) => {
    const outcome = await raisedWhileOffline(page)
    expect(outcome.states).toEqual(['acknowledged'])
  })

  test(`back online after a restore, the page was never reloaded, run ${run}`, async ({ page }) => {
    const outcome = await raisedWhileOffline(page)
    expect(outcome.sameLoad).toBe(true)
  })
}
