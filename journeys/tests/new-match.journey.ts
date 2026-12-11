import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { NewMatchPage } from '../../web-client/e2e/pages.ts'

// Starting a match with no network: Start match saves it on the device and opens its first game,
// and once the device is back online the sync run the browser's online event asks for sends it to
// the api, which holds it: the journal's entry for the match, which the api's answer marks
// acknowledged, shows the server holds it. That the server then lists it is matches.journey.ts.

// Opens New match once the app is available offline, as it is to anyone who has visited before, goes
// offline, and starts a match against no one. Gives the match's id.
async function startOffline(page: Page, context: BrowserContext): Promise<string> {
  const newMatch = new NewMatchPage(page)
  await newMatch.goto()
  await newMatch.heading.waitFor()
  await newMatch.waitUntilAvailableOffline()
  await context.setOffline(true)
  await newMatch.startMatch.click()
  return newMatch.findOpenMatchId()
}

test('a match started offline opens its first game', async ({ page, context }) => {
  await startOffline(page, context)
  await expect(new NewMatchPage(page).gameOneHeading).toBeVisible()
})

test('a match started offline waits on the device while it is offline', async ({ page, context }) => {
  const id = await startOffline(page, context)
  expect(await new NewMatchPage(page).journalState(id)).toEqual({ state: 'held' })
})

test('a match started offline is held by the server once the device is back online', async ({
  page,
  context,
}) => {
  const id = await startOffline(page, context)
  await context.setOffline(false)
  await expect
    .poll(() => new NewMatchPage(page).journalState(id))
    .toEqual({ state: 'acknowledged', answer: 'holds' })
})
