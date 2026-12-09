/// <reference types="node" />
// The sync cycle's pull (sync.ts, steps 6 and 7) against a stand-in for GET /api/v1/pull: a stubbed
// fetch that answers each pull as the test says, and each post as the test says (by default a 503,
// so the send changes nothing and the pull's effect stands alone). Each test runs a cycle on a
// journal stored straight into IndexedDB and compares what it left behind with what is expected.
//
// Expected results never come from sync.ts. What a server's epoch does to a journal comes from the
// core's own case file (core/vectors/journal.json, its see_epoch cases written from the
// SyncDecisions Dafny spec's SeeEpoch) through sync-cases.ts; where a test builds its own journal,
// from the design's rule (design 5, "A new epoch"): a higher epoch, or the first one heard, returns
// every record to held; an equal or lower one changes nothing.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadCore, type Core } from '../core/load-core.ts'
import { fromHex } from '../lib/hex.ts'
import { metaStore, recordsStore } from './journal-database.ts'
import { cases, heldJournals, sendOrder, settledJournals, stateOf, type SeeEpochCase } from './sync-cases.ts'
import {
  asStored,
  describeStored,
  holdSyncLock,
  json,
  perBehaviour,
  serveBoth,
  snapshot,
  spread,
  store,
  storedJournal,
  storedJournals,
  stubEnvironment,
  writeMeta,
  type CaseEntry,
  type Journal,
  type Posted,
  type Respond,
  type RespondToPull,
  type Stored,
} from './sync-test-journal.ts'
import { syncCycle, type PullResult, type SyncOptions, type SyncResult } from './sync.ts'

let core: Core
beforeAll(async () => {
  core = await loadCore()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const thePull = { method: 'GET', path: '/api/v1/pull', query: '' }
const refuse503: Respond = async () => json(503, {})

// The api's pull document for `epoch`.
function pullDocument(epoch: number) {
  return { meta: { epoch } }
}
const answerPull = (epoch: number): RespondToPull => async () => json(200, pullDocument(epoch))

// How many entries of `entries` are not held.
const notHeld = (entries: CaseEntry[]) => entries.filter(([, , state]) => state !== 'held').length
const hasHeld = (entries: CaseEntry[]) => entries.some(([, , state]) => state === 'held')

// The journal after a higher epoch, or the first one: every entry held.
const allHeld = (entries: CaseEntry[]) => entries.map(([n]) => ({ entry: n, state: { state: 'held' } }))

// What a pull that hears `seen` gives, by the design's rule, on a journal that after its send has
// `epoch` and `returnable` entries not held.
function pullHearing(seen: number, epoch: number | null, returnable: number): PullResult {
  if (epoch === null) return { pull: 'first-epoch', epoch: seen, returned: returnable }
  if (seen > epoch) return { pull: 'new-epoch', previous: epoch, epoch: seen, returned: returnable }
  if (seen === epoch) return { pull: 'same-epoch', epoch }
  return { pull: 'lower-ignored', pullEpoch: seen, epoch }
}

// Journals with at least one entry not held, so a return to held shows.
const answeredJournals: Journal[] = [...cases.next_batch, ...cases.apply_reply, ...cases.see_epoch].filter(
  (c) => notHeld(c.journal) > 0,
)
const answeredSettled = answeredJournals.filter((c) => !hasHeld(c.journal))
const everyJournal: Journal[] = [...heldJournals, ...settledJournals]

// A higher epoch than any journal here has heard, a different one for each i.
const raised = (i: number) => 1_000_000 + i

// --- The server's epoch, as the core's case file says --------------------------------------------

type Era = 'higher' | 'same' | 'lower' | 'none'
function eraOf(c: SeeEpochCase): Era {
  if (c.epoch === null) return 'none'
  if (c.seen === c.epoch) return 'same'
  return c.seen > c.epoch ? 'higher' : 'lower'
}

type SeeRun = { c: SeeEpochCase; index: number; stored: Stored }

// `perBehaviour` see_epoch cases of one era, spread over the file, each stored with real records and
// a list holding strangers (which the pull must leave alone).
function seeRuns(era: Era): SeeRun[] {
  const chosen = cases.see_epoch.map((c, index) => ({ c, index })).filter(({ c }) => eraOf(c) === era)
  return spread(chosen, perBehaviour * 2)
    .map(({ c, index }, i) => ({ c, index, stored: storedJournal(c, 2000 + i) }))
    .filter((r): r is SeeRun => r.stored !== undefined)
    .slice(0, perBehaviour)
}

// What a cycle leaves after its post is refused (503) and its pull hears the case's epoch.
function expectedSeen({ c, stored }: SeeRun) {
  const send = hasHeld(c.journal)
    ? ({ sync: 'failed', reason: 'unexpected-status', status: 503 } as const)
    : ({ sync: 'nothing-to-send' } as const)
  const before = new Map(c.journal.map(([n, , state]) => [n, state]))
  const returned = c.expected.journal.filter(([n, , state]) => state === 'held' && before.get(n) !== 'held').length
  const pull: PullResult =
    c.epoch === null
      ? { pull: 'first-epoch', epoch: c.expected.epoch, returned }
      : c.seen > c.epoch
        ? { pull: 'new-epoch', previous: c.epoch, epoch: c.expected.epoch, returned }
        : c.seen === c.epoch
          ? { pull: 'same-epoch', epoch: c.epoch }
          : { pull: 'lower-ignored', pullEpoch: c.seen, epoch: c.epoch }
  return {
    result: { ...send, pull },
    pulls: [thePull],
    journal: c.expected.journal.map(([n, , state]) => ({ entry: n, state: stateOf(state) })),
    epoch: c.expected.epoch,
    unusable: stored.unusable,
  }
}

async function runSeen({ c, stored }: SeeRun) {
  stubEnvironment()
  await store(stored)
  const { pulls } = serveBoth(core, refuse503, answerPull(c.seen))
  const result = await syncCycle()
  return { result, pulls, ...(await snapshot(stored.records)) }
}

const seeLabel = (r: SeeRun) => `case ${r.index}`

describe("the server's epoch, as the core's case file says", () => {
  it.each(seeRuns('higher').map((r) => [seeLabel(r), r] as const))(
    'a higher epoch returns every record to held, and is kept (%s)',
    async (_, run) => {
      expect(await runSeen(run)).toEqual(expectedSeen(run))
    },
  )

  it.each(seeRuns('none').map((r) => [seeLabel(r), r] as const))(
    'a journal that has heard no epoch takes the server\'s (%s)',
    async (_, run) => {
      expect(await runSeen(run)).toEqual(expectedSeen(run))
    },
  )

  it.each(seeRuns('same').map((r) => [seeLabel(r), r] as const))(
    'the epoch the journal has heard changes nothing (%s)',
    async (_, run) => {
      expect(await runSeen(run)).toEqual(expectedSeen(run))
    },
  )

  it.each(seeRuns('lower').map((r) => [seeLabel(r), r] as const))(
    'a lower epoch changes nothing (%s)',
    async (_, run) => {
      expect(await runSeen(run)).toEqual(expectedSeen(run))
    },
  )
})

// --- The pull runs after the send, whatever the api answered ------------------------------------

// How the stand-in answers the post, which journals each way is tried on, and what the journal's
// epoch and its count of entries not held are once the send is over.
type SendWay = {
  why: string
  journals: Journal[]
  answer: (posted: Posted, stored: Stored, i: number) => Promise<Response>
  after: (stored: Stored) => { epoch: number | null; returnable: number }
}

const asItWas = (stored: Stored) => ({ epoch: stored.epoch, returnable: notHeld(stored.entries) })

// Every record sent answered with an answer its kind gets, so each is no longer held.
function acknowledgeAll(posted: Posted, stored: Stored, epoch: number): Response {
  const kindOf = new Map([...stored.records].map(([n, r]) => [r.id, stored.entries.find(([m]) => m === n)![1]]))
  return json(200, {
    data: posted.ids.map((id) => ({
      type: 'record',
      id,
      attributes: { answer: kindOf.get(id) === 'request' ? 'applied' : 'holds' },
    })),
    meta: { stamp: '0'.repeat(16), epoch },
  })
}

const sendWays: SendWay[] = [
  {
    why: 'a reply applied',
    journals: heldJournals,
    answer: async (posted, stored) => acknowledgeAll(posted, stored, stored.epoch ?? 1),
    // The reply's effect comes from the core's apply_reply, which the case file checks
    // (core/journal.test.ts). Every journal here has at most 100 held, so all are sent.
    after: (stored) => {
      const id = (n: number) => stored.records.get(n)!.id
      const applied = core.apply_reply(
        stored.entries.map(([n, kind, state]) => ({ id: fromHex(id(n)), kind, state: stateOf(state) })),
        stored.epoch,
        stored.epoch ?? 1,
        sendOrder(stored.entries).map((n) => {
          const kind = stored.entries.find(([m]) => m === n)![1]
          return { id: fromHex(id(n)), answer: { answer: kind === 'request' ? 'applied' : 'holds' } }
        }),
      )
      return {
        epoch: applied.epoch,
        returnable: applied.entries.filter((entry) => entry.state.state !== 'held').length,
      }
    },
  },
  {
    why: 'a reply from a lower epoch, ignored',
    journals: heldJournals.filter((j) => j.epoch !== null && j.epoch >= 2),
    answer: async (posted, stored) => acknowledgeAll(posted, stored, stored.epoch! - 1),
    after: asItWas,
  },
  {
    why: 'nothing to send',
    journals: settledJournals,
    answer: async () => json(503, {}),
    after: asItWas,
  },
  {
    why: 'a 400 for a damaged parcel',
    journals: heldJournals,
    answer: async () => json(400, { errors: [{ code: 'damaged_parcel', detail: 'the bytes are not a parcel' }] }),
    after: asItWas,
  },
  {
    why: 'a 413 for a parcel too large',
    journals: heldJournals,
    answer: async () =>
      json(413, { errors: [{ code: 'parcel_too_large', detail: 'too large', meta: { max_bytes: 1000 } }] }),
    after: asItWas,
  },
  {
    why: 'a 421 for another environment',
    journals: heldJournals,
    answer: async () =>
      json(421, {
        errors: [
          {
            code: 'wrong_environment',
            detail: 'another environment',
            meta: { parcel_environment: 3, server_environment: 1 },
          },
        ],
      }),
    after: asItWas,
  },
  {
    why: 'a status the api does not give',
    journals: heldJournals,
    answer: async (_p, _s, i) => json([500, 502, 503, 504, 404][i % 5], {}),
    after: asItWas,
  },
  {
    why: 'a malformed reply',
    journals: heldJournals,
    answer: async (_p, _s, i) => (i % 2 === 0 ? new Response('not json', { status: 200 }) : json(200, { data: [] })),
    after: asItWas,
  },
  {
    why: 'a reply that names other records',
    journals: heldJournals,
    answer: async (posted, stored) => acknowledgeAll({ ...posted, ids: posted.ids.slice(1) }, stored, 1),
    after: asItWas,
  },
]

describe('the pull runs after the send, whatever the api answered', () => {
  for (const [w, way] of sendWays.entries()) {
    it.each(storedJournals(way.journals, perBehaviour, 3000 + w * 100).map((s, i) => [describeStored(s), s, i] as const))(
      `${way.why}, then a higher epoch: every record held at the new epoch (%s)`,
      async (_, stored, i) => {
        stubEnvironment()
        await store(stored)
        serveBoth(core, (posted) => way.answer(posted, stored, i), answerPull(raised(i)))
        const result = await syncCycle()
        const { epoch, returnable } = way.after(stored)
        const { journal, epoch: epochNow } = await snapshot(stored.records)
        expect({ pull: result.sync === 'busy' ? undefined : result.pull, journal, epoch: epochNow }).toEqual({
          pull: pullHearing(raised(i), epoch, returnable),
          journal: allHeld(stored.entries),
          epoch: raised(i),
        })
      },
    )
  }
})

// --- When the pull is skipped -------------------------------------------------------------------

// Each way a cycle ends without pulling: how it is set up, and the result expected.
type SkipWay = {
  why: string
  journals: Journal[]
  setUp: () => void
  answer: Respond
  options?: SyncOptions
  result: SyncResult
}

const neverAnswers: Respond = (_posted, signal) =>
  new Promise((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(signal!.reason))
  })

function stopAt(step: string): SyncOptions {
  return {
    pause: async (at) => {
      if (at === step) throw new Error('the context died')
    },
  }
}

const skipped = { pull: 'skipped' } as const
const interrupted: SyncResult = { sync: 'failed', reason: 'interrupted', pull: skipped }

const skipWays: SkipWay[] = [
  {
    why: 'the post fails before any reply',
    journals: heldJournals,
    setUp: stubEnvironment,
    answer: async () => {
      throw new TypeError('fetch failed')
    },
    result: { sync: 'failed', reason: 'unreachable', pull: skipped },
  },
  {
    why: 'the post gets no reply in time',
    journals: heldJournals,
    setUp: stubEnvironment,
    answer: neverAnswers,
    options: { timeout: 5 },
    result: { sync: 'failed', reason: 'timed-out', pull: skipped },
  },
  {
    why: 'the cycle stops once it holds the lock',
    journals: everyJournal,
    setUp: stubEnvironment,
    answer: refuse503,
    options: stopAt('locked'),
    result: interrupted,
  },
  {
    why: 'the cycle stops once its parcel is packed',
    journals: heldJournals,
    setUp: stubEnvironment,
    answer: refuse503,
    options: stopAt('batched'),
    result: interrupted,
  },
  {
    why: 'the cycle stops once its reply is checked',
    journals: heldJournals,
    setUp: stubEnvironment,
    answer: async (posted) =>
      json(200, {
        data: posted.ids.map((id) => ({ type: 'record', id, attributes: { answer: 'retry_later' } })),
        meta: { stamp: '0'.repeat(16), epoch: 1 },
      }),
    options: stopAt('replied'),
    result: interrupted,
  },
  {
    why: 'the cycle stops once its send is over',
    journals: everyJournal,
    setUp: stubEnvironment,
    answer: refuse503,
    options: stopAt('sent'),
    result: interrupted,
  },
  {
    why: 'the device has no environment',
    journals: everyJournal,
    setUp: () => vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', ''),
    answer: refuse503,
    result: { sync: 'failed', reason: 'no-environment', pull: skipped },
  },
  {
    why: 'the browser has no Web Locks',
    journals: everyJournal,
    setUp: () => {
      stubEnvironment()
      vi.stubGlobal('navigator', {})
    },
    answer: refuse503,
    result: { sync: 'failed', reason: 'locks-unavailable', pull: skipped },
  },
  {
    why: 'the browser has no IndexedDB',
    journals: everyJournal,
    setUp: () => {
      stubEnvironment()
      vi.stubGlobal('indexedDB', undefined)
    },
    answer: refuse503,
    result: { sync: 'failed', reason: 'storage-unavailable', pull: skipped },
  },
]

describe('when the pull is skipped', () => {
  for (const [w, way] of skipWays.entries()) {
    it.each(storedJournals(way.journals, perBehaviour, 4000 + w * 100).map((s, i) => [describeStored(s), s, i] as const))(
      `${way.why}: no pull, and the result says so (%s)`,
      async (_, stored, i) => {
        await store(stored)
        way.setUp()
        const { pulls } = serveBoth(core, way.answer, answerPull(raised(i)))
        const result = await syncCycle(way.options)
        vi.unstubAllGlobals()
        expect({ result, pulls, ...(await snapshot(stored.records)) }).toEqual({
          result: way.result,
          pulls: [],
          ...asStored(stored),
        })
      },
    )
  }
})

// --- A pull that changes nothing ----------------------------------------------------------------

const unexpectedStatuses = [
  500, 502, 503, 504, 404, 401, 403, 405, 409, 422, 429, 201, 202, 204, 206, 418, 451, 507, 410,
  400, 413, 421, 431, 505, 599,
]

// A reply to the pull that is not the api's document, a different way for each i. Each would raise
// the epoch if it were read as one.
function malformedPull(i: number): Response {
  const epoch = raised(i)
  const ways: (() => Response)[] = [
    () => new Response('not json', { status: 200 }),
    () => new Response('', { status: 200 }),
    () => new Response('{"meta": {"epoch": ', { status: 200 }),
    () => json(200, {}),
    () => json(200, null),
    () => json(200, []),
    () => json(200, [pullDocument(epoch)]),
    () => json(200, { epoch }),
    () => json(200, { meta: null }),
    () => json(200, { meta: {} }),
    () => json(200, { meta: [epoch] }),
    () => json(200, { meta: { Epoch: epoch } }),
    () => json(200, { meta: { epoch: 0 } }),
    () => json(200, { meta: { epoch: -epoch } }),
    () => json(200, { meta: { epoch: epoch + 0.5 } }),
    () => json(200, { meta: { epoch: String(epoch) } }),
    () => json(200, { meta: { epoch: null } }),
    () => json(200, { meta: { epoch: true } }),
    () => json(200, { meta: { epoch: [epoch] } }),
    () => json(200, { meta: { epoch: { value: epoch } } }),
    () => json(200, { meta: { epoch: 2 ** 53 } }),
    () => json(200, { meta: { epoch: 1e300 } }),
    () => json(200, { data: { meta: { epoch } } }),
    () => json(200, { meta: { epochs: [epoch] } }),
    () => new Response(`{"meta": {"epoch": ${epoch}}`, { status: 200 }),
  ]
  return ways[i % ways.length]()
}

type PullFault = { why: string; answer: (i: number) => RespondToPull; options?: SyncOptions; result: (i: number) => PullResult }

const pullFaults: PullFault[] = [
  {
    why: 'the pull fails before any reply',
    answer: () => async () => {
      throw new TypeError('fetch failed')
    },
    result: () => ({ pull: 'failed', reason: 'unreachable' }),
  },
  {
    why: 'the pull gets no reply in time',
    answer: () => (signal) =>
      new Promise((_resolve, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason))
      }),
    options: { timeout: 5 },
    result: () => ({ pull: 'failed', reason: 'timed-out' }),
  },
  {
    why: 'the pull gets a status the api does not give',
    answer: (i) => async () => {
      const status = unexpectedStatuses[i % unexpectedStatuses.length]
      // A body that would raise the epoch, where a status may have one.
      return status === 204 ? new Response(null, { status }) : json(status, pullDocument(raised(i)))
    },
    result: (i) => ({ pull: 'failed', reason: 'unexpected-status', status: unexpectedStatuses[i % unexpectedStatuses.length] }),
  },
  {
    why: 'the pull gets a malformed reply',
    answer: (i) => async () => malformedPull(i),
    result: () => ({ pull: 'failed', reason: 'malformed-reply' }),
  },
]

describe('a pull that changes nothing', () => {
  for (const [f, fault] of pullFaults.entries()) {
    it.each(storedJournals(answeredJournals, perBehaviour, 5000 + f * 100).map((s, i) => [describeStored(s), s, i] as const))(
      `${fault.why}: every state, the epoch and the list as they were (%s)`,
      async (_, stored, i) => {
        stubEnvironment()
        await store(stored)
        // The post is refused at once, so only the pull can time out.
        serveBoth(core, refuse503, fault.answer(i))
        const result = await syncCycle(fault.options)
        expect({ pull: result.sync === 'busy' ? undefined : result.pull, ...(await snapshot(stored.records)) }).toEqual({
          pull: fault.result(i),
          ...asStored(stored),
        })
      },
    )
  }
})

// Epochs that are not a whole number from 1 to 2^53 - 1, the api's range, each in an otherwise
// good document: some would read as a number if coerced.
const nearMissEpochs = (i: number): unknown[] => [
  0,
  -1,
  -raised(i),
  0.5,
  raised(i) + 0.25,
  String(raised(i)),
  `${raised(i)}.0`,
  null,
  true,
  false,
  [raised(i)],
  [],
  {},
  2 ** 53,
  2 ** 53 + 2,
  1e300,
  'NaN',
  '',
  ' ',
  'Infinity',
  raised(i) * 1e10,
  Number.MAX_VALUE,
  '1e3',
  `0x${raised(i).toString(16)}`,
  ` ${raised(i)} `,
]

describe("the pull's epoch", () => {
  it.each(storedJournals(answeredJournals, perBehaviour, 5900).map((s, i) => [describeStored(s), s, i] as const))(
    'an epoch out of the api\'s range is a malformed reply, and changes nothing (%s)',
    async (_, stored, i) => {
      stubEnvironment()
      await store(stored)
      const epochs = nearMissEpochs(i)
      serveBoth(core, refuse503, async () => json(200, { meta: { epoch: epochs[i % epochs.length] } }))
      const result = await syncCycle()
      expect({ pull: result.sync === 'busy' ? undefined : result.pull, ...(await snapshot(stored.records)) }).toEqual({
        pull: { pull: 'failed', reason: 'malformed-reply' },
        ...asStored(stored),
      })
    },
  )
})

// --- The pull's reply, read tolerantly ----------------------------------------------------------

// The api's pull document with members it may add later, a different way for each i: none of them
// may stop the epoch being heard.
function withAddedMembers(i: number): unknown {
  const epoch = raised(i)
  const stamp = '0123456789abcdef'
  const record = { type: 'record', id: 'ab'.repeat(32), attributes: { body: 'AAAA', signature: 'BBBB' } }
  const ways: unknown[] = [
    { meta: { epoch, stamp } },
    { data: [], meta: { epoch } },
    { data: [record], meta: { epoch, stamp } },
    { meta: { epoch }, links: { next: '/api/v1/pull?page[after]=abc' } },
    { meta: { epoch, position: 'abc' } },
    { meta: { epoch }, jsonapi: { version: '1.1' } },
    { meta: { epoch }, included: [] },
    { meta: { epoch, requests: [] } },
    { meta: { epoch, stamp, more: true } },
    { meta: { epoch, server: { name: 'fortymm' } } },
    { meta: { epoch }, errors: null },
    { data: null, meta: { epoch } },
    { data: { requests: [] }, meta: { epoch } },
    { meta: { epoch, note: 'x'.repeat(10_000) } },
    { meta: { epoch, epochs: [1, 2] } },
    { links: {}, data: [], meta: { stamp, epoch } },
    { meta: { epoch, position: null } },
    { meta: { epoch }, extra: [1, 2, 3] },
    { meta: { epoch, 'some-key': 1 } },
    { meta: { epoch, stamp: 7 } },
    { meta: { epoch }, data: [record, record] },
    { version: 2, meta: { epoch } },
    { meta: { epoch, nested: { deeper: { deepest: [] } } } },
    { meta: { epoch, Epoch: 1 } },
    { meta: { epoch }, links: { self: '/api/v1/pull' }, data: [] },
  ]
  return ways[i % ways.length]
}

describe("the pull's reply, read tolerantly", () => {
  it.each(storedJournals(answeredJournals, perBehaviour, 6000).map((s, i) => [describeStored(s), s, i] as const))(
    'members the api may add later are ignored, and the epoch heard (%s)',
    async (_, stored, i) => {
      stubEnvironment()
      await store(stored)
      serveBoth(core, refuse503, async () => json(200, withAddedMembers(i)))
      const result = await syncCycle()
      const { journal, epoch } = await snapshot(stored.records)
      expect({ pull: result.sync === 'busy' ? undefined : result.pull, journal, epoch }).toEqual({
        pull: pullHearing(raised(i), stored.epoch, notHeld(stored.entries)),
        journal: allHeld(stored.entries),
        epoch: raised(i),
      })
    },
  )
})

// --- The pull's apply ---------------------------------------------------------------------------

// Journals with entries not held whose epoch is null or below the one another context writes, so
// that a pull working on the journal as it was read before would return them to held.
describe("the pull's apply", () => {
  // Another context hears epoch `written` while the pull is out. The apply must work on the
  // journal as it now is: the server's epoch is that one, or lower.
  for (const [k, { why, seen }] of [
    { why: 'the same epoch, heard meanwhile, changes nothing', seen: (written: number) => written },
    { why: 'a lower epoch than one heard meanwhile changes nothing', seen: (written: number) => written - 1 },
  ].entries()) {
    it.each(storedJournals(answeredJournals, perBehaviour, 7000 + k * 100).map((s, i) => [describeStored(s), s, i] as const))(
      `reads the journal again: ${why} (%s)`,
      async (_, stored, i) => {
        stubEnvironment()
        await store(stored)
        const written = raised(i) + 1
        serveBoth(core, refuse503, answerPull(seen(written)))
        const result = await syncCycle({
          pause: async (step) => {
            if (step === 'pulled') await writeMeta(written, stored.unusable)
          },
        })
        expect({ pull: result.sync === 'busy' ? undefined : result.pull, ...(await snapshot(stored.records)) }).toEqual({
          pull: pullHearing(seen(written), written, 0),
          ...asStored({ ...stored, epoch: written }),
        })
      },
    )
  }

  // The write of the epoch, or of the states, fails: the other must not change either, so both
  // are one transaction. (An epoch raised while records stay acknowledged would never send them
  // again.)
  for (const [k, { what, failing }] of [
    { what: 'the epoch leaves the states', failing: metaStore },
    { what: 'the states leaves the epoch', failing: recordsStore },
  ].entries()) {
    it.each(storedJournals(answeredJournals, perBehaviour, 7500 + k * 100).map((s, i) => [describeStored(s), s, i] as const))(
      `a failed write of ${what} unchanged too (%s)`,
      async (_, stored, i) => {
        stubEnvironment()
        await store(stored)
        serveBoth(core, refuse503, answerPull(raised(i)))
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
          if (this.name === failing) {
            this.transaction.abort()
            throw new DOMException('the disk is full', 'QuotaExceededError')
          }
          return put.apply(this, args)
        }
        let result: SyncResult
        try {
          result = await syncCycle()
        } finally {
          IDBObjectStore.prototype.put = put
        }
        expect({ pull: result.sync === 'busy' ? undefined : result.pull, ...(await snapshot(stored.records)) }).toEqual({
          pull: { pull: 'failed', reason: 'write-failed' },
          ...asStored(stored),
        })
      },
    )
  }
})

// --- The lock -----------------------------------------------------------------------------------

describe('the sync lock, while the pull runs', () => {
  for (const [k, step] of (['sent', 'pulled'] as const).entries()) {
    it.each(storedJournals(everyJournal, perBehaviour, 8000 + k * 100).map((s, i) => [describeStored(s), s, i] as const))(
      `a second cycle is busy at "${step}" (%s)`,
      async (_, stored, i) => {
        stubEnvironment()
        await store(stored)
        serveBoth(core, refuse503, answerPull(raised(i)))
        let second: Promise<SyncResult> | undefined
        await syncCycle({
          pause: async (at) => {
            if (at === step) {
              second = syncCycle()
              await second
            }
          },
        })
        expect(await second).toEqual({ sync: 'busy' })
      },
    )
  }

  // While the lock is held elsewhere, the cycle does nothing at all: no pull either.
  it.each(storedJournals(everyJournal, perBehaviour, 8500).map((s, i) => [describeStored(s), s, i] as const))(
    'a cycle while another context holds the lock does not pull (%s)',
    async (_, stored, i) => {
      stubEnvironment()
      await store(stored)
      const { pulls } = serveBoth(core, refuse503, answerPull(raised(i)))
      const release = await holdSyncLock()
      const result = await syncCycle()
      release()
      expect({ result, pulls }).toEqual({ result: { sync: 'busy' }, pulls: [] })
    },
  )
})

// --- After a new epoch --------------------------------------------------------------------------

describe('after a new epoch', () => {
  it.each(storedJournals(answeredJournals, perBehaviour, 9000).map((s, i) => [describeStored(s), s, i] as const))(
    'the next cycle sends every record again, with the new epoch (%s)',
    async (_, stored, i) => {
      stubEnvironment()
      await store(stored)
      serveBoth(core, refuse503, answerPull(raised(i)))
      await syncCycle()
      const { posts } = serveBoth(core, refuse503, answerPull(raised(i)))
      await syncCycle()
      const order = sendOrder(stored.entries.map(([n, kind]) => [n, kind, 'held'] as CaseEntry)).slice(0, 100)
      expect(posts).toEqual([
        { path: '/api/v1/parcels', query: `?epoch=${raised(i)}`, ids: order.map((n) => stored.records.get(n)!.id) },
      ])
    },
  )

  // A device with nothing to send still hears the new epoch: the case this cut is for.
  it.each(storedJournals(answeredSettled, perBehaviour, 9500).map((s, i) => [describeStored(s), s, i] as const))(
    'a journal with nothing held hears it, and posts nothing in that cycle (%s)',
    async (_, stored, i) => {
      stubEnvironment()
      await store(stored)
      const { posts, pulls } = serveBoth(core, refuse503, answerPull(raised(i)))
      const result = await syncCycle()
      const { journal, epoch } = await snapshot(stored.records)
      expect({ result, posts, pulls, journal, epoch }).toEqual({
        result: { sync: 'nothing-to-send', pull: pullHearing(raised(i), stored.epoch, notHeld(stored.entries)) },
        posts: [],
        pulls: [thePull],
        journal: allHeld(stored.entries),
        epoch: raised(i),
      })
    },
  )
})

