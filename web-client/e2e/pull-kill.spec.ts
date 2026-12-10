import { expect, test } from '@playwright/test'
import { kill, openAfterKill, withBrowser, type Launch } from './kill-browser.ts'
import { JournalPage, type StoredEntry } from './journal.page.ts'
import { countPlayersNamed } from './players-api.ts'
import { raiseEpoch, serverEpoch } from './server-epoch.ts'

// A sync cycle's pull (src/journal/sync.ts, steps 6 and 7) killed or cut off after the server's
// epoch went up, in a real browser against the real api (design 5, "A new epoch"; 5.5, "Kill at
// every step of a sync cycle"). Each run is a new device: a browser of its own, whose tab of the
// journal harness makes the device key, saves its hello and runs a cycle that gets it
// acknowledged. Then the server's epoch is raised for real, in the database, as an operator does
// after a restore (server-epoch.ts), and a cycle is started that is stopped at one point:
// - before the pull: the send is over (nothing was held), the pull not yet asked (the tab stops
//   dead there);
// - mid-pull: the pull has left the tab but is held at the network;
// - after the pull's reply, before applying it: the reply has reached the tab and passed its
//   check, and the tab stops dead before the transaction that applies it;
// - after the apply: the cycle has ended.
// At each, the tab's renderer is killed with SIGKILL, as the operating system kills an app. And
// one fault without a kill: the pull blocked at the network.
//
// The journal must then hold the hello acknowledged at the old epoch (the pull's apply had not
// run), or held at the new one (it had): nothing in between. Then a new tab runs two cycles, the
// most it takes (the first hears the new epoch and returns the hello to held, if the cut came
// before that; the next sends it with the new epoch), which must end with the hello acknowledged
// at the server's new epoch and the api holding one copy.
//
// These raise the dev database's epoch, so they run only in the `epoch` project, one at a time,
// after everything else (playwright.config.ts).

const pulls = '**/api/v1/pull'

type Point = 'before the pull' | 'mid-pull' | "after the pull's reply, before applying it" | 'after the apply' | 'pull blocked'

type Outcome = {
  // The journal just after the cut, before any further cycle.
  afterCut: { states: string[]; epoch: number | null }
  // The epoch the hello was first acknowledged at, and the one the server was raised to.
  heardFirst: number
  raisedTo: number
  // The journal after two further cycles, the server's epoch then, and how many players the api
  // lists under the device's username.
  afterNext: { states: string[]; epoch: number | null }
  serverAfter: number
  copies: number
}

const states = (entries: StoredEntry[]) => entries.map((entry) => entry.state)

async function cutAt(launch: Launch, point: Point): Promise<Outcome> {
  return withBrowser(launch, async (context, server) => {
    const tab = await JournalPage.open(context)
    await tab.launch()
    const username = await tab.username()
    if (username === undefined) throw new Error('no username')
    const first = await tab.sync()
    if (first.sync !== 'applied' || first.epoch === undefined) {
      throw new Error(`the first cycle gave ${JSON.stringify(first)}`)
    }
    const raisedTo = await raiseEpoch()

    let afterCut: JournalPage
    if (point === 'pull blocked') {
      await context.route(pulls, (route) => route.abort('failed'))
      const cut = await tab.sync()
      if (cut.pull?.reason !== 'unreachable') throw new Error(`the cut cycle gave ${JSON.stringify(cut)}`)
      await context.unroute(pulls)
      afterCut = tab
    } else if (point === 'after the apply') {
      const cut = await tab.sync()
      if (cut.pull?.pull !== 'new-epoch') throw new Error(`the cycle gave ${JSON.stringify(cut)}`)
      await kill(server, tab)
      afterCut = await openAfterKill(context)
    } else {
      if (point === 'mid-pull') {
        let reached!: () => void
        const atPoint = new Promise<void>((resolve) => {
          reached = resolve
        })
        // Held for ever: the reply never reaches the tab.
        await context.route(pulls, () => reached())
        await tab.startSync()
        await atPoint
        await context.unroute(pulls)
      } else {
        await tab.startSync(point === 'before the pull' ? 'sent' : 'pulled')
        await tab.findHung()
      }
      await kill(server, tab)
      afterCut = await openAfterKill(context)
    }
    const cutMeta = await afterCut.readMeta()
    const cutStates = states(await afterCut.readJournal())
    await afterCut.sync()
    await afterCut.sync()
    const nextMeta = await afterCut.readMeta()
    return {
      afterCut: { states: cutStates, epoch: cutMeta.epoch },
      heardFirst: first.epoch,
      raisedTo,
      afterNext: { states: states(await afterCut.readJournal()), epoch: nextMeta.epoch },
      serverAfter: await serverEpoch(),
      copies: await countPlayersNamed(context.request, username),
    }
  })
}

const points: Point[] = [
  'before the pull',
  'mid-pull',
  "after the pull's reply, before applying it",
  'after the apply',
  'pull blocked',
]

// Whether the pull's apply had run when the cut came.
const applied = (point: Point) => point === 'after the apply'

test.describe.configure({ mode: 'serial' })

for (const point of points) {
  for (let run = 1; run <= 20; run++) {
    test.describe(`a pull cut ${point}, run ${run}`, () => {
      let outcome: Outcome
      test.beforeAll(async ({ playwright, launchOptions, channel }) => {
        outcome = await cutAt({ playwright, launchOptions, channel }, point)
      })

      test(
        applied(point)
          ? 'leaves the hello held at the new epoch'
          : 'leaves the hello acknowledged at the old epoch',
        () => {
          expect(outcome.afterCut).toEqual(
            applied(point)
              ? { states: ['held'], epoch: outcome.raisedTo }
              : { states: ['acknowledged'], epoch: outcome.heardFirst },
          )
        },
      )

      test('is followed by cycles that leave the hello acknowledged at the new epoch', () => {
        expect(outcome.afterNext).toEqual({ states: ['acknowledged'], epoch: outcome.raisedTo })
      })

      test("leaves the server's epoch where it was raised to", () => {
        expect(outcome.serverAfter).toBe(outcome.raisedTo)
      })

      test('leaves one copy on the server', () => {
        expect(outcome.copies).toBe(1)
      })
    })
  }
}
