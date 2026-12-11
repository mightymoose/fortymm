import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { AppLayoutPage, MatchesPage, NewMatchPage } from '../../web-client/e2e/pages.ts'

// A match one device starts is listed by the server on another device's matches page. The first
// device starts it against no one and waits until the api holds it (the journal's entry is
// acknowledged); a second device, a new browser context that never saw the match, opens the
// matches list and searches for the first device's username. The second device has nothing on
// it, so only the api can have listed the match. Matches are listed newest first across the whole
// dev database, so the journey searches rather than hoping the match is on the first page.

// Starts a match on `page`'s device against no one and waits until the api holds it. Gives the
// match's id and the device's username.
async function startAndSend(page: Page): Promise<{ id: string; username: string }> {
  const newMatch = new NewMatchPage(page)
  await newMatch.goto()
  await newMatch.heading.waitFor()
  const username = await new AppLayoutPage(page).findUsername()
  await newMatch.startMatch.click()
  const id = await newMatch.findOpenMatchId()
  await expect
    .poll(() => newMatch.journalState(id))
    .toEqual({ state: 'acknowledged', answer: 'holds' })
  return { id, username }
}

// Opens the matches list on a new device and searches for `username`. Gives the list and the
// device's context, for the caller to close.
async function listOnAnotherDevice(
  browser: Browser,
  username: string,
): Promise<{ matches: MatchesPage; context: BrowserContext }> {
  const context = await browser.newContext()
  const matches = new MatchesPage(await context.newPage())
  await matches.goto()
  await matches.search(username)
  return { matches, context }
}

test('a match started on one device is listed on another device', async ({ page, browser }) => {
  const { id, username } = await startAndSend(page)
  const { matches, context } = await listOnAnotherDevice(browser, username)
  try {
    await expect(matches.match(id)).toBeVisible()
  } finally {
    await context.close()
  }
})

test('a match started against no one is listed with an unnamed opponent', async ({
  page,
  browser,
}) => {
  const { id, username } = await startAndSend(page)
  const { matches, context } = await listOnAnotherDevice(browser, username)
  try {
    await expect(matches.match(id)).toContainText('Unnamed opponent')
  } finally {
    await context.close()
  }
})
