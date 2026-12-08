import { expect, test } from '@playwright/test'
import { AppLayoutPage, PlayersPage } from '../../web-client/e2e/pages.ts'

// A new device opens the app at the players list: its key and hello are made in the browser, the
// sync run at start sends the hello to the api, and the api lists the player it introduces. The
// list shows 25 players a page, A–Z, so the journey searches for the device's own username rather
// than hoping it is on the first page.
test('a new device finds its own username on the players page', async ({ page }) => {
  const players = new PlayersPage(page)
  await players.goto()
  const username = await new AppLayoutPage(page).findUsername()
  await players.search(username)
  await expect(players.player(username)).toBeVisible()
})
