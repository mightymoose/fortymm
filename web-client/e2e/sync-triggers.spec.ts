import { expect, test, type BrowserContext, type Route } from '@playwright/test'
import { AppLayoutPage } from './app-layout.page.ts'
import { DevicePage } from './device.page.ts'
import { acknowledgedRecords, recordsForThisBuild } from './journal-records.ts'
import { JournalPage, serveHarness } from './journal.page.ts'
import { PlayersPage } from './players.page.ts'

// When the sync loop runs (src/journal/sync-triggers.ts), in the real app and the journal harness
// (which runs the app's own modules on the app's origin), against the real api. Each test has a
// fresh browser context: a new device. Nothing here reloads a page.
//
// The records saved are ones the real api acknowledges whenever they arrive (journal-records.ts's
// acknowledgedRecords), so "acknowledged" means the run sent them.

const parcels = '**/api/v1/parcels**'

// Holds every parcel post of `context` at the network until the returned `release` is called; then
// they go on to the api. `posting` resolves once the first is held.
async function holdPosts(context: BrowserContext) {
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  let posting!: () => void
  const first = new Promise<void>((resolve) => (posting = resolve))
  await context.route(parcels, async (route: Route) => {
    posting()
    await released
    await route.continue()
  })
  return { posting: first, release }
}

// Fails every parcel post of `context` as if the network were down, until the returned function
// is called.
async function failPosts(context: BrowserContext) {
  const fail = (route: Route) => route.abort('internetdisconnected')
  await context.route(parcels, fail)
  return () => context.unroute(parcels, fail)
}

// Counts the parcel posts `context` makes.
function countPosts(context: BrowserContext) {
  const posts = { count: 0 }
  context.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/v1/parcels')) posts.count += 1
  })
  return posts
}

async function harness(context: BrowserContext) {
  await serveHarness(context)
  return JournalPage.open(context)
}

const states = async (journal: JournalPage) => (await journal.readJournal()).map((entry) => entry.state)

test('a record saved is sent and acknowledged with no reload and no other trigger', async ({ context }) => {
  const journal = await harness(context)
  await journal.saveAndSync([acknowledgedRecords[0]])
  await journal.settle()
  expect(await states(journal)).toEqual(['acknowledged'])
})

test('a hello whose cycle failed is sent once the browser comes back online', async ({ context }) => {
  const restore = await failPosts(context)
  const device = new DevicePage(await context.newPage())
  await device.goto()
  await device.findSyncMark()
  await restore()
  await context.setOffline(true)
  await context.setOffline(false)
  expect(await device.findJournalStates(2)).toEqual(['acknowledged'])
})

// The tab's visibility is faked (DevicePage.hideAndShow says why).
test('a hello whose cycle failed is sent once the tab is hidden and shown again', async ({ context }) => {
  const restore = await failPosts(context)
  const device = new DevicePage(await context.newPage())
  await device.goto()
  await device.findSyncMark()
  await restore()
  await device.hideAndShow()
  expect(await device.findJournalStates(2)).toEqual(['acknowledged'])
})

test('a record saved while this tab is posting is sent by the same run', async ({ context }) => {
  const journal = await harness(context)
  await journal.launch()
  const { posting, release } = await holdPosts(context)
  await journal.requestSync()
  await posting
  await journal.saveAndSync([acknowledgedRecords[1]])
  release()
  await journal.settle()
  expect(await states(journal)).toEqual(['acknowledged', 'acknowledged'])
})

test("a record saved while another tab's cycle holds the sync lock is still sent", async ({ context }) => {
  const { posting, release } = await holdPosts(context)
  const app = new DevicePage(await context.newPage())
  await app.goto()
  await posting
  const journal = await harness(context)
  await journal.saveAndSync([acknowledgedRecords[2]])
  release()
  await journal.settle()
  expect(await states(journal)).toEqual(['acknowledged', 'acknowledged'])
})

// While the first post is held: ten saves, online and visible, all at once.
async function burst(context: BrowserContext) {
  const journal = await harness(context)
  await journal.launch()
  await journal.followTriggers()
  const posts = countPosts(context)
  const { posting, release } = await holdPosts(context)
  await journal.requestSync()
  await posting
  await journal.saveAndSync(acknowledgedRecords.slice(3, 13))
  await journal.fireOnlineAndVisible()
  release()
  await journal.settle()
  return { journal, posts }
}

test('a burst of triggers during a cycle ends with every record acknowledged', async ({ context }) => {
  const { journal } = await burst(context)
  expect(await states(journal)).toEqual(Array<string>(11).fill('acknowledged'))
})

test('a burst of triggers during a cycle makes one more post, not one each', async ({ context }) => {
  const { posts } = await burst(context)
  expect(posts.count).toBe(2)
})

test('a backlog over 100 goes up as more than one post from one trigger', async ({ context }) => {
  const journal = await harness(context)
  await journal.saveAll(recordsForThisBuild.slice(0, 150))
  const posts = countPosts(context)
  await journal.requestSync()
  await journal.settle()
  expect(posts.count).toBeGreaterThan(1)
})

test("a players list loaded before the hello is acknowledged shows this device's player after it", async ({ context }) => {
  const { posting, release } = await holdPosts(context)
  const page = await context.newPage()
  const players = new PlayersPage(page)
  await players.goto()
  await posting
  const username = await new AppLayoutPage(page).findUsername()
  await players.search(username)
  release()
  await expect(players.player(username)).toBeVisible()
})
