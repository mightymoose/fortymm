import { expect, test } from '@playwright/test'
import { kill, openAfterKill, withBrowser, type Launch } from './kill-browser.ts'
import { JournalPage, type JournalMeta, type StoredEntry } from './journal.page.ts'
import { recordsForThisBuild, seeded } from './journal-records.ts'

// A kill during the pull's apply (src/journal/sync.ts, step 7), at a random moment once the pull's
// reply is handed over: the states and the epoch must change together or not at all (design 5,
// "A new epoch"). The one outcome that matters is an epoch raised while records stay acknowledged:
// they would never be offered again.
//
// Each run is a new device: a browser of its own, whose tab of the journal harness saves 99 records
// and its hello, a full batch, so the apply writes 100 records and takes long enough for a kill to
// land inside it. Both the post and the pull are answered here, never by the api: a first cycle
// gets every record acknowledged at epoch 5 and hears 5; a second has nothing to send and hears 7,
// and its tab is killed while it applies that.

const parcels = '**/api/v1/parcels**'
const pulls = '**/api/v1/pull'
const firstEpoch = 5
const newEpoch = 7

type Classified = 'none of it' | 'all of it' | 'part of it'

// Whether the journal shows none of the new epoch, all of it, or part of it.
function classify(entries: StoredEntry[], meta: JournalMeta): Classified {
  const none = entries.every((entry) => entry.state !== 'held') && meta.epoch === firstEpoch
  const all = entries.every((entry) => entry.state === 'held') && meta.epoch === newEpoch
  return none ? 'none of it' : all ? 'all of it' : 'part of it'
}

async function killDuringPullApply(launch: Launch, seed: number): Promise<Classified> {
  const random = seeded(seed)
  const extras = [...recordsForThisBuild]
    .map((record) => ({ record, key: random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ record }) => record)
    .slice(0, 99)
  return withBrowser(launch, async (context, server) => {
    const tab = await JournalPage.open(context)
    await tab.saveAll(extras)
    await tab.launch()
    const ids = (await tab.readJournal()).map((entry) => entry.id)
    await context.route(parcels, async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          data: ids.map((id) => ({ type: 'record', id, attributes: { answer: 'holds' } })),
          meta: { stamp: '0'.repeat(16), epoch: firstEpoch },
        },
      })
    })
    let pullEpoch = firstEpoch
    await context.route(pulls, (route) => route.fulfill({ status: 200, json: { meta: { epoch: pullEpoch } } }))
    const first = await tab.sync()
    if (first.sync !== 'applied' || first.pull?.pull !== 'same-epoch') {
      throw new Error(`the first cycle gave ${JSON.stringify(first)}`)
    }
    pullEpoch = newEpoch
    // The tab tells the test once the pull's reply has passed its check, just before the apply.
    await tab.startSync(undefined, 'pulled')
    await tab.findHung()
    // A random moment from then to past the apply.
    await new Promise((resolve) => setTimeout(resolve, random() * 20))
    await kill(server, tab)
    const after = await openAfterKill(context)
    const verdict = classify(await after.readJournal(), await after.readMeta())
    console.log(`a kill during the pull's apply, run ${seed}: ${verdict}`)
    return verdict
  })
}

for (let run = 1; run <= 20; run++) {
  test(`a kill during the pull's apply leaves all of the new epoch or none of it, run ${run}`, async ({
    playwright,
    launchOptions,
    channel,
  }) => {
    expect(await killDuringPullApply({ playwright, launchOptions, channel }, run)).not.toBe('part of it')
  })
}
