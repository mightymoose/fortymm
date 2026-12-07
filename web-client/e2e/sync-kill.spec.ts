import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type BrowserServer,
  type LaunchOptions,
} from '@playwright/test'
import { killRenderers, reaped } from './kill-renderers.ts'
import { JournalPage, serveHarness, type JournalMeta, type StoredEntry } from './journal.page.ts'
import { recordsForThisBuild, seeded } from './journal-records.ts'
import { countPlayersNamed } from './players-api.ts'

// A sync cycle (src/journal/sync.ts) killed or cut off, in a real browser against the real api
// (design 5.5, "Kill at every step of a sync cycle"). Each run is a new device: a browser of its
// own, whose tab of the journal harness (e2e/journal-harness/) makes the device key and saves its
// hello, then starts a cycle that is stopped at one point:
// - before sending: the parcel is packed, nothing posted (the tab stops dead there);
// - mid-send: the post has left the tab but is held at the network, so the api never sees it;
// - after the server committed: the api has taken the post and answered, but the answer is held
//   at the network and never reaches the tab;
// - after the reply, before marking: the reply has reached the tab and passed its check, and the
//   tab stops dead before the transaction that applies it.
// At each, the tab's renderer is killed with SIGKILL (kill-renderers.ts), as the operating system
// kills an app. Then a new tab runs a further cycle, which must end with the hello acknowledged
// and the api holding one copy: its username listed once among the players.
//
// Two faults without a kill follow the same way: the post blocked (it fails before the api sees
// it), and the reply lost after the api stored the hello. And a kill during the apply itself, at
// a random moment once the reply is handed over, must leave the states, the epoch and the list
// of records whose answer could not be used all changed together or none of them.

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

const parcels = '**/api/v1/parcels**'

// A browser of its own, so its renderers are this run's alone. Runs `body` and closes it.
async function withBrowser<T>(
  { playwright, launchOptions, channel }: Launch,
  body: (context: BrowserContext, server: BrowserServer) => Promise<T>,
): Promise<T> {
  const server = await playwright.chromium.launchServer({ ...launchOptions, channel })
  const browser = await playwright.chromium.connect(server.wsEndpoint())
  try {
    const context = await browser.newContext()
    await serveHarness(context)
    return await body(context, server)
  } finally {
    await browser.close()
    await server.close()
  }
}

// Kills every renderer of `server`, waits until `tab` is gone and the browser has reaped them.
async function kill(server: BrowserServer, tab: JournalPage) {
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
}

// A new tab once the killed renderer is gone (see journal-kill-at-step.spec.ts).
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

type Outcome = {
  // The journal's states just after the cut, before any further cycle.
  statesAfterCut: string[]
  // The further cycle's result, the journal's states after it, and how many players the api
  // lists under the device's username.
  next: { sync: string; reason?: string }
  statesAfterNext: string[]
  copies: number
}

type Point =
  | 'before sending'
  | 'mid-send'
  | 'after the server committed'
  | 'after the reply, before marking'
  | 'post blocked'
  | 'reply lost after the server stored it'

const states = (entries: StoredEntry[]) => entries.map((entry) => entry.state)

async function cutAt(launch: Launch, point: Point): Promise<Outcome> {
  return withBrowser(launch, async (context, server) => {
    const tab = await JournalPage.open(context)
    await tab.launch()
    const username = await tab.username()
    if (username === undefined) throw new Error('no username')

    let reached!: () => void
    const atPoint = new Promise<void>((resolve) => {
      reached = resolve
    })
    if (point === 'mid-send') {
      // Held for ever: the api never sees it.
      await context.route(parcels, () => reached())
    } else if (point === 'after the server committed') {
      await context.route(parcels, async (route) => {
        await route.fetch()
        reached()
      })
    } else if (point === 'post blocked') {
      await context.route(parcels, (route) => route.abort('failed'))
    } else if (point === 'reply lost after the server stored it') {
      await context.route(parcels, async (route) => {
        await route.fetch()
        await route.abort('failed')
      })
    }

    let afterCut: JournalPage
    if (point === 'post blocked' || point === 'reply lost after the server stored it') {
      const first = await tab.sync()
      if (first.sync !== 'failed') throw new Error(`the cut cycle gave ${JSON.stringify(first)}`)
      await context.unroute(parcels)
      afterCut = tab
    } else {
      const hang = { 'before sending': 'batched', 'after the reply, before marking': 'replied' } as const
      const step = point === 'before sending' || point === 'after the reply, before marking' ? hang[point] : undefined
      await tab.startSync(step)
      if (step !== undefined) await tab.findHung()
      else await atPoint
      // Later posts go to the api; one held here stays held until the kill ends it.
      await context.unroute(parcels)
      await kill(server, tab)
      afterCut = await openAfterKill(context)
    }
    const statesAfterCut = states(await afterCut.readJournal())
    const next = await afterCut.sync()
    const statesAfterNext = states(await afterCut.readJournal())
    const copies = await countPlayersNamed(context.request, username)
    return { statesAfterCut, next, statesAfterNext, copies }
  })
}

const points: Point[] = [
  'before sending',
  'mid-send',
  'after the server committed',
  'after the reply, before marking',
  'post blocked',
  'reply lost after the server stored it',
]

for (const point of points) {
  for (let run = 1; run <= 20; run++) {
    test.describe(`a cycle cut ${point}, run ${run}`, () => {
      test.describe.configure({ mode: 'serial' })
      let outcome: Outcome
      test.beforeAll(async ({ playwright, launchOptions, channel }) => {
        outcome = await cutAt({ playwright, launchOptions, channel }, point)
      })

      test('leaves the hello held', () => {
        expect(outcome.statesAfterCut).toEqual(['held'])
      })

      test('is followed by a cycle that applies its reply', () => {
        expect(outcome.next).toMatchObject({ sync: 'applied' })
      })

      test('is followed by a cycle that leaves the hello acknowledged', () => {
        expect(outcome.statesAfterNext).toEqual(['acknowledged'])
      })

      test('leaves one copy on the server', () => {
        expect(outcome.copies).toBe(1)
      })
    })
  }
}

// --- A kill during the apply -------------------------------------------------------------------

// The reply handed to the tab: every record answered so that each changes (the hello "applied",
// an answer a record that is not a request never gets, so it is also listed), from epoch 7, which
// a new device has never heard. It never reaches the api.
const replyEpoch = 7

type Classified = 'none of it' | 'all of it' | 'part of it'

// Whether the journal shows none of the reply, all of it, or part of it.
function classify(entries: StoredEntry[], meta: JournalMeta, hello: string): Classified {
  const none =
    entries.every((entry) => entry.state === 'held') && meta.epoch === null && meta.unusable.length === 0
  const all =
    entries.every((entry) => entry.state !== 'held') &&
    meta.epoch === replyEpoch &&
    meta.unusable.includes(hello)
  return none ? 'none of it' : all ? 'all of it' : 'part of it'
}

async function killDuringApply(launch: Launch, seed: number): Promise<Classified> {
  const random = seeded(seed)
  const extras = [...recordsForThisBuild]
    .map((record) => ({ record, key: random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ record }) => record)
    // A full batch with the hello, so the apply writes 100 records and takes long enough for a kill
    // to land inside it.
    .slice(0, 99)
  return withBrowser(launch, async (context, server) => {
    const tab = await JournalPage.open(context)
    await tab.saveAll(extras)
    await tab.launch()
    const extraIds = new Set(extras.map((record) => record.id))
    const hello = (await tab.readJournal()).find((entry) => !extraIds.has(entry.id))!.id
    await context.route(parcels, async (route) => {
      const ids = [hello, ...extraIds]
      await route.fulfill({
        status: 200,
        json: {
          data: ids.map((id) => ({
            type: 'record',
            id,
            attributes: { answer: id === hello ? 'applied' : 'holds' },
          })),
          meta: { stamp: '0'.repeat(16), epoch: replyEpoch },
        },
      })
    })
    // The tab tells the test once the reply has passed its check, just before the apply.
    await tab.startSync(undefined, 'replied')
    await tab.findHung()
    // A random moment from then to past the apply.
    await new Promise((resolve) => setTimeout(resolve, random() * 20))
    await context.unroute(parcels)
    await kill(server, tab)
    const after = await openAfterKill(context)
    const verdict = classify(await after.readJournal(), await after.readMeta(), hello)
    console.log(`a kill during the apply, run ${seed}: ${verdict}`)
    return verdict
  })
}

for (let run = 1; run <= 20; run++) {
  test(`a kill during the apply leaves all of the reply or none of it, run ${run}`, async ({
    playwright,
    launchOptions,
    channel,
  }) => {
    expect(await killDuringApply({ playwright, launchOptions, channel }, run)).not.toBe('part of it')
  })
}
