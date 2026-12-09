/// <reference types="node" />
// When the sync loop runs (sync-triggers.ts). Two kinds of test:
//
// - runs driven by scripted cycles: each case lists the results its cycles give, in order, and
//   the number of cycles (and waits, and acknowledgements) written out by hand from the rules in
//   sync-triggers.ts's header. Every script goes on, after the case's own results, with full
//   batches all acknowledged, so a run that does not stop where it should makes more cycles;
// - runs of the real cycle (sync.ts) on a journal stored straight into IndexedDB, against a stubbed
//   POST /api/v1/parcels that unpacks what was posted with the core. What must be posted and left
//   behind is worked out here from the records stored and the server's answers, never asked of the
//   code under test.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadCore, type Core } from '../core/load-core.ts'
import { syncLock } from '../device/locks.ts'
import { epochKey, metaStore, openJournal, recordsStore, unusableKey } from './journal-database.ts'
import { readJournal } from './journal-reader.ts'
import { idOf } from './sync-cases.ts'
import {
  appendAndSync,
  createSyncRuns,
  followSyncTriggers,
  type SyncRuns,
} from './sync-triggers.ts'
import { syncCycle, type SyncResult } from './sync.ts'
import { goodRecords, refusedRecords, type TestRecord } from './test-records.ts'

// The environment the real cycles here run in (compose's), and the records a save takes in it.
const environment = 3
const ownRecords = goodRecords.filter((r) => r.environment === environment)
// How many cases each behaviour gets.
const perBehaviour = 25
// The limit on cycles a run makes, as the plan agreed it: 50.
const agreedLimit = 50

let core: Core
beforeAll(async () => {
  core = await loadCore()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

// --- Scripted cycles --------------------------------------------------------------------------

// A cycle's result, written short: "A100/37" applied, 100 sent and 37 acknowledged; "N" nothing
// to send; "B" busy; "F" failed (unreachable); "I" a reply from an older epoch, ignored. Each pull
// but the skipped one after "F" hears the epoch the journal has, so changes nothing.
function result(code: string): SyncResult {
  const same = { pull: { pull: 'same-epoch', epoch: 2 } } as const
  if (code === 'N') return { sync: 'nothing-to-send', ...same }
  if (code === 'B') return { sync: 'busy' }
  if (code === 'F') return { sync: 'failed', reason: 'unreachable', pull: { pull: 'skipped' } }
  if (code === 'I') return { sync: 'ignored', sent: 100, replyEpoch: 1, epoch: 2, ...same }
  const applied = /^A(\d+)\/(\d+)$/.exec(code)
  if (!applied) throw new Error(`not a result: ${code}`)
  const [sent, acknowledged] = [Number(applied[1]), Number(applied[2])]
  return { sync: 'applied', sent, acknowledged, unusable: 0, epoch: 2, ...same }
}

// A backstop for runs that never stop: past this many cycles or posts, everything fails, so a wrong
// version with no limit fails its tests instead of spinning for ever.
const backstop = 200

// A run's cycles: `codes`, then full batches all acknowledged (until the backstop). Counts cycles,
// waits and acknowledgements.
function scripted(codes: string[], limit = 100) {
  const counts = { cycles: 0, waits: 0, acknowledged: 0 }
  const runs = createSyncRuns({
    limit,
    cycle: async () => {
      const code = counts.cycles >= backstop ? 'F' : (codes[counts.cycles] ?? `A${limit}/${limit}`)
      counts.cycles += 1
      return result(code)
    },
    waitForLock: async () => {
      counts.waits += 1
    },
    onAcknowledged: () => {
      counts.acknowledged += 1
    },
  })
  return { runs, counts }
}

// [the cycles' results, how many cycles the run makes]
const stopCases: [string[], number][] = [
  [['N'], 1],
  [['F'], 1],
  [['I'], 1],
  [['A1/1'], 1],
  [['A99/99'], 1],
  [['A100/0'], 1],
  [['A100/100', 'N'], 2],
  [['A100/100', 'A50/50'], 2],
  [['A100/100', 'A100/0'], 2],
  [['A100/100', 'F'], 2],
  [['A100/100', 'I'], 2],
  [['A100/1', 'A100/1', 'A100/0'], 3],
  [['A100/100', 'A100/100', 'A100/100', 'A100/0'], 4],
  [['A100/100', 'A100/100', 'A99/99'], 3],
  [['A100/50', 'A100/50', 'A100/50', 'A100/50', 'A100/0'], 5],
  [['A100/100', 'A100/0', 'A100/100'], 2],
  [['F', 'A100/100'], 1],
  [['I', 'A100/100'], 1],
  [['A100/0', 'A100/100'], 1],
  [['A60/60', 'A100/100'], 1],
  [['A100/99', 'F'], 2],
  [['A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/100', 'F'], 6],
  [['A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/0'], 8],
  [['A100/3', 'A100/2', 'A100/1', 'A100/0'], 4],
  [['A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/0'], 10],
]

describe('a run', () => {
  it.each(stopCases.map(([codes, cycles]) => [codes.join(' '), codes, cycles] as const))(
    'goes on only after a full batch with a record acknowledged (%s)',
    async (_, codes, cycles) => {
      const { runs, counts } = scripted(codes)
      await runs.request()
      expect(counts.cycles).toBe(cycles)
    },
  )

  // [the batch limit, the cycles' results]: none of them ends the run, so it stops at the limit.
  const endless: [number, string[]][] = [
    [100, []],
    [100, ['A100/1']],
    [100, ['A100/100', 'A100/50', 'A100/1']],
    [100, Array<string>(49).fill('A100/2')],
    [100, Array<string>(60).fill('A100/100')],
    [100, Array<string>(agreedLimit + 10).fill('A100/37')],
    [1, []],
    [1, ['A1/1']],
    [2, ['A2/1', 'A2/2']],
    [3, []],
    [10, ['A10/10', 'A10/1']],
    [25, []],
    [50, ['A50/49']],
    [99, []],
    [99, ['A99/1']],
    [100, ['A101/1']],
    [100, ['A150/150']],
    [200, ['A200/100']],
    [250, []],
    [7, Array<string>(agreedLimit).fill('A7/7')],
    [100, ['A100/100', 'A100/100', 'A100/100']],
    [100, Array<string>(48).fill('A100/100')],
    [100, Array<string>(51).fill('A100/99')],
    [5, ['A5/5', 'A6/1', 'A5/2']],
    [1000, []],
  ]
  it.each(endless.map(([limit, codes], i) => [`${i}: limit ${limit}`, limit, codes] as const))(
    'stops at the limit when every cycle acknowledges a full batch (%s)',
    async (_, limit, codes) => {
      const { runs, counts } = scripted(codes, limit)
      await runs.request()
      expect(counts.cycles).toBe(agreedLimit)
    },
  )
})

describe('busy', () => {
  // [the cycles' results, cycles, waits for the lock]
  const busyCases: [string[], number, number][] = [
    [['B', 'F'], 2, 1],
    [['B', 'B'], 2, 1],
    [['B', 'A100/100', 'A100/100', 'B', 'B'], 4, 1],
    [['B', 'A1/1'], 2, 1],
    [['B', 'A100/0'], 2, 1],
    [['B', 'A100/100', 'F'], 3, 1],
    [['B', 'A100/100', 'B'], 3, 1],
    [['B', 'A100/100', 'A100/100', 'B'], 4, 1],
    [['B', 'B', 'A100/100'], 2, 1],
    [['A100/100', 'B', 'B'], 3, 1],
    [['A100/100', 'B', 'A100/100', 'B'], 4, 1],
    [['B', 'A100/50', 'B', 'A100/100'], 3, 1],
    [['A100/100', 'A100/100', 'A100/100', 'B', 'B'], 5, 1],
    [['B', 'A100/100', 'A100/100', 'A100/100', 'A100/100', 'B'], 6, 1],
    [['A100/100', 'A100/100', 'B', 'A100/100', 'B'], 5, 1],
    [['A100/1', 'B', 'A100/1', 'B', 'N'], 4, 1],
    [['B', 'A100/100', 'A100/100', 'A100/100', 'B', 'A2/2'], 5, 1],
    [['B', 'B', 'F'], 2, 1],
    [['B', 'B', 'N'], 2, 1],
    [['A100/100', 'B', 'B', 'N'], 3, 1],
    [['B', 'A100/7', 'B', 'N'], 3, 1],
    [['A100/100', 'B', 'A100/100', 'A100/100', 'B', 'I'], 5, 1],
    [['B', 'A100/100', 'B', 'F'], 3, 1],
    [['B', 'B', 'B'], 2, 1],
    [['A100/7', 'A100/7', 'B', 'B', 'A1/1'], 4, 1],
  ]
  it.each(busyCases.map(([codes, cycles, waits]) => [codes.join(' '), codes, { cycles, waits }] as const))(
    'waits for the lock and tries once more, once a run (%s)',
    async (_, codes, expected) => {
      const { runs, counts } = scripted(codes)
      await runs.request()
      expect({ cycles: counts.cycles, waits: counts.waits }).toEqual(expected)
    },
  )
})

describe('acknowledged', () => {
  // [the cycles' results, how many times onAcknowledged is told]
  const acknowledgedCases: [string[], number][] = [
    [['N'], 0],
    [['F'], 0],
    [['A100/100', 'A100/100', 'A100/0'], 2],
    [['B', 'A100/100', 'A100/0'], 1],
    [['A100/40', 'A100/0'], 1],
    [['A100/0'], 0],
    [['A1/1'], 1],
    [['A99/99'], 1],
    [['A100/100', 'N'], 1],
    [['A100/100', 'A1/1'], 2],
    [['A100/100', 'A100/0'], 1],
    [['A100/1', 'A100/1', 'A0/0'], 2],
    [['B', 'A5/5'], 1],
    [['A100/100', 'B', 'A5/5'], 2],
    [['A100/100', 'F'], 1],
    [['A100/100', 'I'], 1],
    [['A100/100', 'A100/100', 'A100/100', 'N'], 3],
    [['A100/0', 'A100/0'], 0],
    [['A100/1', 'F'], 1],
    [['A100/100', 'A100/100', 'A100/100', 'A100/100', 'A100/0'], 4],
    [['B', 'A100/100', 'B'], 1],
    [['A100/100', 'A100/100', 'F'], 2],
    [['A100/100', 'A100/100', 'B', 'B'], 2],
    [Array<string>(agreedLimit).fill('A100/1'), agreedLimit],
    [['A2/1'], 1],
  ]
  it.each(acknowledgedCases.map(([codes, told]) => [codes.join(' '), codes, told] as const))(
    'is told after each cycle that acknowledged a record (%s)',
    async (_, codes, told) => {
      const { runs, counts } = scripted(codes)
      await runs.request()
      expect(counts.acknowledged).toBe(told)
    },
  )
})

// --- Requests during a run --------------------------------------------------------------------

// A run whose cycles each wait for the test to let them finish, every one "nothing to send".
function gated() {
  const counts = { cycles: 0 }
  let startedNow: () => void = () => {}
  let started = new Promise<void>((resolve) => (startedNow = resolve))
  let finishNow: () => void = () => {}
  const runs = createSyncRuns({
    cycle: async () => {
      counts.cycles += 1
      const finished = new Promise<void>((resolve) => (finishNow = resolve))
      startedNow()
      await finished
      return { sync: 'nothing-to-send', pull: { pull: 'same-epoch', epoch: 2 } }
    },
    waitForLock: async () => {},
  })
  return {
    runs,
    counts,
    // Resolves once the next cycle has started and is waiting.
    started: () => started,
    // Lets the waiting cycle finish.
    release: () => {
      started = new Promise<void>((resolve) => (startedNow = resolve))
      finishNow()
    },
  }
}

describe('requests during a run', () => {
  // [requests while the first cycle is out, requests while the second is out, cycles]
  const burstCases: [number, number, number][] = [
    [0, 0, 1],
    [1, 0, 2],
    [2, 0, 2],
    [3, 0, 2],
    [5, 0, 2],
    [10, 0, 2],
    [50, 0, 2],
    [1, 1, 3],
    [1, 2, 3],
    [2, 1, 3],
    [4, 4, 3],
    [10, 10, 3],
    [7, 1, 3],
    [1, 7, 3],
    [20, 3, 3],
    [3, 20, 3],
    [100, 100, 3],
    [6, 0, 2],
    [8, 0, 2],
    [12, 0, 2],
    [15, 15, 3],
    [25, 0, 2],
    [1, 25, 3],
    [30, 30, 3],
    [9, 2, 3],
  ]
  it.each(burstCases.map(([first, second, cycles]) => [`${first} then ${second}`, first, second, cycles] as const))(
    'go round once more when the run ends, however many (%s)',
    async (_, first, second, cycles) => {
      const { runs, counts, started, release } = gated()
      const run = runs.request()
      await started()
      const during = Array.from({ length: first }, () => runs.request())
      release()
      if (first > 0) {
        await started()
        during.push(...Array.from({ length: second }, () => runs.request()))
        release()
      }
      if (second > 0) {
        await started()
        release()
      }
      await Promise.all([run, ...during])
      expect(counts.cycles).toBe(cycles)
    },
  )

  it.each(Array.from({ length: perBehaviour }, (_, i) => [i + 1] as const))(
    'a request after a run has ended starts a new one (%i runs)',
    async (count) => {
      const { runs, counts } = scripted(Array<string>(count).fill('N'))
      for (let i = 0; i < count; i++) await runs.request()
      expect(counts.cycles).toBe(count)
    },
  )
})

// --- The browser's events ---------------------------------------------------------------------

class FakeDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = 'hidden'
}

type TriggerEvent = 'online' | 'offline' | 'visible' | 'hidden' | 'stop'

// Fires `events` at a window and a document followed by followSyncTriggers, and counts requests.
function fire(events: TriggerEvent[]): number {
  let requests = 0
  const runs: SyncRuns = {
    request: async () => {
      requests += 1
    },
  }
  const window = new EventTarget()
  const document = new FakeDocument()
  const stop = followSyncTriggers(runs, { window, document })
  for (const event of events) {
    if (event === 'online' || event === 'offline') window.dispatchEvent(new Event(event))
    if (event === 'visible' || event === 'hidden') {
      document.visibilityState = event
      document.dispatchEvent(new Event('visibilitychange'))
    }
    if (event === 'stop') stop()
  }
  stop()
  return requests
}

describe("the browser's events", () => {
  // [the events, how many runs they ask for]
  const eventCases: [TriggerEvent[], number][] = [
    [[], 0],
    [['visible'], 1],
    [['offline', 'hidden'], 0],
    [['stop', 'online', 'visible'], 0],
    [['online', 'visible'], 2],
    [['online', 'hidden'], 1],
    [['offline', 'online', 'visible'], 2],
    [['visible', 'online', 'online'], 3],
    [['hidden', 'online'], 1],
    [['online', 'offline', 'visible'], 2],
    [['visible', 'visible', 'online'], 3],
    [['hidden', 'hidden', 'online'], 1],
    [['online', 'visible', 'stop', 'online'], 2],
    [['online', 'hidden', 'stop', 'visible'], 1],
    [['offline', 'hidden', 'online'], 1],
    [['online', 'online', 'visible'], 3],
    [['visible', 'hidden', 'visible', 'online'], 3],
    [['hidden', 'visible', 'hidden', 'online'], 2],
    [['online', 'offline', 'online', 'visible'], 3],
    [['online', 'visible', 'offline', 'visible', 'stop', 'online'], 3],
    [['visible', 'online', 'hidden', 'hidden'], 2],
    [['online', 'online', 'online', 'hidden'], 3],
    [['hidden', 'online', 'hidden'], 1],
    [['visible', 'offline', 'online'], 2],
    [['online', 'visible', 'visible', 'visible'], 4],
  ]
  it.each(eventCases.map(([events, requests]) => [events.join(' ') || 'none', events, requests] as const))(
    'online and becoming visible ask for a run; offline and hidden do not (%s)',
    (_, events, requests) => {
      expect(fire(events)).toBe(requests)
    },
  )
})

// --- Real cycles ------------------------------------------------------------------------------

function stubEnvironment() {
  vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(environment))
}

// `records` stored straight into the journal as held, in that order, with no epoch heard.
async function storeHeld(records: TestRecord[]): Promise<void> {
  const database = await openJournal()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction([recordsStore, metaStore], 'readwrite')
      records.forEach((r, i) => {
        transaction.objectStore(recordsStore).add({
          id: r.id,
          order: i + 1,
          body: r.record.body,
          signature: r.record.signature,
          kind: r.kind,
          state: { state: 'held' },
        })
      })
      transaction.objectStore(metaStore).put(null, epochKey)
      transaction.objectStore(metaStore).put([], unusableKey)
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

// How the stand-in server answers the `post`th post (from 0) of records `ids`.
type Answering = (post: number, ids: string[]) => Promise<Response>

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// Every record answered `answer`, from epoch `epoch`.
function reply(ids: string[], answer: string, epoch = 1): Response {
  return json(200, {
    data: ids.map((id) => ({ type: 'record', id, attributes: { answer } })),
    meta: { stamp: '0'.repeat(16), epoch },
  })
}

// Each record `ids[i]` answered `answer(i)`, from epoch 1.
function answered(ids: string[], answer: (i: number) => string): Response {
  return json(200, {
    data: ids.map((id, i) => ({ type: 'record', id, attributes: { answer: answer(i) } })),
    meta: { stamp: '0'.repeat(16), epoch: 1 },
  })
}

const holdsAll: Answering = async (_, ids) => reply(ids, 'holds')

// Stubs fetch with `answering`, and gives the ids of each post, as it is posted. A pull is
// answered with the epoch of the last reply to a post (1 before any), as a server keeping to its
// own word would, so it changes nothing.
function serve(answering: Answering): string[][] {
  const posts: string[][] = []
  let serverEpoch = 1
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (new URL(url, 'http://device.test').pathname === '/api/v1/pull') {
      return json(200, { meta: { epoch: serverEpoch } })
    }
    const parcel = core.unpack(new Uint8Array(await (init.body as Blob).arrayBuffer()))
    const ids = parcel.records.map((r) => idOf(r.body))
    posts.push(ids)
    if (posts.length > backstop) return json(500, {})
    const response = await answering(posts.length - 1, ids)
    const said = (await response.clone().json().catch(() => undefined)) as { meta?: { epoch?: number } } | undefined
    if (typeof said?.meta?.epoch === 'number') serverEpoch = said.meta.epoch
    return response
  })
  return posts
}

// The ids of the journal's entries still held, in journal order. (Every answer here is "holds",
// which some kinds never get: those end with no answer kept, but no longer held all the same.)
async function stillHeld(): Promise<string[]> {
  return (await readJournal()).filter((entry) => entry.state.state === 'held').map((entry) => entry.id)
}

// Real records for a backlog: distinct bodies of every environment but this one (a cycle does not
// check them), so none is a record a test saves.
const otherRecords = goodRecords.filter((r) => r.environment !== environment)
function backlog(count: number, from = 0): TestRecord[] {
  const records = otherRecords.slice(from, from + count)
  if (records.length !== count) throw new Error(`only ${records.length} records from ${from}`)
  return records
}

// The real cycle, with the limit of 100.
function realRuns(onResult?: (result: SyncResult) => void) {
  return createSyncRuns({ cycle: () => syncCycle(), onResult })
}

describe('a backlog, on the real cycle', () => {
  const sizes = [0, 1, 2, 50, 99, 100, 101, 150, 199, 200, 201, 250, 299, 300, 301, 350, 37, 120, 180, 220, 260, 310, 340, 345, 5]
  it.each(sizes.map((n) => [n] as const))(
    'goes up in batches of at most 100 until nothing is held (%i held)',
    async (held) => {
      stubEnvironment()
      await storeHeld(backlog(held))
      const posts = serve(holdsAll)
      await realRuns().request()
      const sizesPosted = posts.map((ids) => ids.length)
      const expected = Array.from({ length: Math.ceil(held / 100) }, (_, i) => Math.min(100, held - i * 100))
      expect(sizesPosted).toEqual(expected)
    },
  )

  it.each(sizes.map((n) => [n] as const))(
    'ends with nothing held (%i held)',
    async (held) => {
      stubEnvironment()
      await storeHeld(backlog(held, 400))
      serve(holdsAll)
      await realRuns().request()
      expect(await stillHeld()).toEqual([])
    },
  )

  // [held, how the server answers, how many posts the run makes]
  const stopping: [number, string, Answering, number][] = [
    [1, 'retry later', async (_, ids) => reply(ids, 'retry_later'), 1],
    [100, 'retry later', async (_, ids) => reply(ids, 'retry_later'), 1],
    [150, 'retry later', async (_, ids) => reply(ids, 'retry_later'), 1],
    [250, 'retry later', async (_, ids) => reply(ids, 'retry_later'), 1],
    [350, 'retry later', async (_, ids) => reply(ids, 'retry_later'), 1],
    [1, '500', async () => json(500, {}), 1],
    [150, '500', async () => json(500, {}), 1],
    [350, '500', async () => json(500, {}), 1],
    [150, '503', async () => json(503, {}), 1],
    [250, 'unreachable', async () => Promise.reject(new TypeError('Failed to fetch')), 1],
    [150, 'malformed', async () => json(200, { data: 'no' }), 1],
    [250, 'damaged parcel', async () => json(400, { errors: [{ code: 'damaged_parcel', detail: 'x' }] }), 1],
    [250, 'too large', async () => json(413, { errors: [{ code: 'parcel_too_large', detail: 'x', meta: { max_bytes: 1 } }] }), 1],
    [
      250,
      'wrong environment',
      async () =>
        json(421, {
          errors: [{ code: 'wrong_environment', detail: 'x', meta: { parcel_environment: 3, server_environment: 4 } }],
        }),
      1,
    ],
    [250, 'retry later after one batch', async (post, ids) => reply(ids, post === 0 ? 'holds' : 'retry_later'), 2],
    [350, 'retry later after two batches', async (post, ids) => reply(ids, post < 2 ? 'holds' : 'retry_later'), 3],
    [350, '500 after one batch', async (post, ids) => (post === 0 ? reply(ids, 'holds') : json(500, {})), 2],
    [350, '500 after two batches', async (post, ids) => (post < 2 ? reply(ids, 'holds') : json(500, {})), 3],
    [250, 'unreachable after one batch', async (post, ids) => (post === 0 ? reply(ids, 'holds') : Promise.reject(new TypeError('x'))), 2],
    // One record a batch acknowledged: each cycle gets somewhere, so only the limit stops it.
    [250, 'retry later for all but the first', async (_, ids) => answered(ids, (i) => (i === 0 ? 'holds' : 'retry_later')), agreedLimit],
    [350, 'an older epoch after one batch', async (post, ids) => reply(ids, 'holds', post === 0 ? 5 : 4), 2],
    // 100 sent, 99 acknowledged; then the 51 left, under a full batch.
    [150, 'retry later for the last record only', async (_, ids) => answered(ids, (i) => (i === ids.length - 1 ? 'retry_later' : 'holds')), 2],
    [100, 'holds', holdsAll, 1],
    [200, 'holds', holdsAll, 2],
    [300, 'holds', holdsAll, 3],
  ]
  it.each(stopping.map(([held, name, answering, posts]) => [`${held} held, ${name}`, held, answering, posts] as const))(
    'a run that gets nowhere stops; it never spins (%s)',
    async (_, held, answering, posts) => {
      stubEnvironment()
      await storeHeld(backlog(held, 200))
      const posted = serve(answering)
      await realRuns().request()
      expect(posted.length).toBe(posts)
    },
  )

  // A server that raises its epoch in every reply sends every record acknowledged before back to
  // held, so with two batches or more held every cycle acknowledges a full batch.
  const raising = [200, 201, 250, 300, 350]
  it.each(raising.map((n) => [n] as const))(
    'a server raising its epoch in every reply is stopped by the limit (%i held)',
    async (held) => {
      stubEnvironment()
      await storeHeld(backlog(held, 100))
      const posted = serve(async (post, ids) => reply(ids, 'holds', post + 1))
      await realRuns().request()
      expect(posted.length).toBe(agreedLimit)
    },
  )
})

// --- Saving, on the real cycle ----------------------------------------------------------------

// Holds the sync lock, as another tab's cycle would, until the returned function is called.
async function holdSyncLock(): Promise<() => void> {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await new Promise<void>((locked) => {
    void navigator.locks.request(syncLock, async () => {
      locked()
      await held
    })
  })
  return release
}

describe('saving', () => {
  it.each(ownRecords.slice(0, perBehaviour).map((r, i) => [i, r] as const))(
    'a record saved is sent and no longer held, with no other trigger (%i)',
    async (_, record) => {
      stubEnvironment()
      serve(holdsAll)
      const { run } = await appendAndSync(realRuns(), record.record)
      await run
      expect(await stillHeld()).toEqual([])
    },
  )

  it.each(ownRecords.slice(25, 25 + perBehaviour).map((r, i) => [i, r] as const))(
    'a record already held asks for no run (%i)',
    async (_, record) => {
      stubEnvironment()
      await storeHeld([record])
      const posts = serve(holdsAll)
      const { run } = await appendAndSync(realRuns(), record.record)
      await run
      expect(posts).toEqual([])
    },
  )

  const refused = Object.values(refusedRecords).flatMap((records) => records.slice(0, 5)).slice(0, perBehaviour)
  it.each(refused.map((r) => [r.name, r] as const))(
    'a record the check refuses asks for no run (%s)',
    async (_, record) => {
      stubEnvironment()
      const posts = serve(holdsAll)
      const { run } = await appendAndSync(realRuns(), record.record)
      await run
      expect(posts).toEqual([])
    },
  )

  // [records held before (at least one, so there is a post to hold), records saved while the first
  // post is out]
  const during: [number, number][] = [
    [3, 1], [1, 1], [2, 1], [5, 1], [10, 1], [1, 2], [1, 3], [3, 3], [8, 5], [5, 5],
    [20, 1], [20, 2], [50, 1], [99, 1], [100, 1], [101, 1], [150, 2], [9, 2], [12, 3], [2, 2],
    [7, 4], [30, 3], [60, 2], [1, 8], [4, 6],
  ]
  it.each(during.map(([before, saved], i) => [`${before} held, ${saved} saved`, before, saved, i] as const))(
    'records saved in this tab while a cycle is posting are all sent (%s)',
    async (_, before, saved, i) => {
      stubEnvironment()
      const own = ownRecords.slice(50 + (i * 5) % 100, 50 + (i * 5) % 100 + saved)
      await storeHeld(backlog(before, 600))
      let release!: () => void
      const released = new Promise<void>((resolve) => (release = resolve))
      let posting!: () => void
      const posted = new Promise<void>((resolve) => (posting = resolve))
      serve(async (post, ids) => {
        if (post === 0) {
          posting()
          await released
        }
        return reply(ids, 'holds')
      })
      const runs = realRuns()
      const first = runs.request()
      await posted
      const saves = []
      for (const r of own) saves.push((await appendAndSync(runs, r.record)).run)
      release()
      await Promise.all([first, ...saves])
      expect(await stillHeld()).toEqual([])
    },
  )

  it.each(ownRecords.slice(150, 150 + perBehaviour).map((r, i) => [i, r] as const))(
    "a record saved while another context's cycle holds the lock is still sent (%i)",
    async (_, record) => {
      stubEnvironment()
      serve(holdsAll)
      const release = await holdSyncLock()
      const { run } = await appendAndSync(realRuns(), record.record)
      // The other context's cycle had read the journal before the save, so it ends without it.
      setTimeout(release, 5)
      await run
      expect(await stillHeld()).toEqual([])
    },
  )
})
