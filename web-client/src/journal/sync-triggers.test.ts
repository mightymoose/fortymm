/// <reference types="node" />
// When the sync loop runs (sync-triggers.ts). Two kinds of test:
//
// - runs driven by scripted cycles: each case lists the results its cycles give, in order, and
//   the number of cycles (and waits, and acknowledgements) written out by hand from the rules in
//   sync-triggers.ts's header. Every script goes on, after the case's own results, with full
//   batches all acknowledged, so a run that does not stop where it should makes more cycles;
// - runs of the real cycle (sync.ts) on a journal stored straight into IndexedDB, against a stubbed
//   POST /api/v1/parcels that unpacks what was posted with the core, and a stubbed GET /api/v1/pull
//   that gives the epoch the case says. What must be posted and left behind is worked out here from
//   the records stored and the server's answers, never asked of the code under test.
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
import { syncCycle, type PullResult, type SyncResult } from './sync.ts'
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

// A cycle's result, written short: its send, then its pull.
// - The send: "A100/37" applied, 100 sent and 37 acknowledged, and "A100/37r5" too with 5 records
//   returned to held by the reply (from a higher epoch); "N" nothing to send; "B" busy (no pull);
//   "F" failed, unreachable (no pull); "S" failed, a status the api does not give (the pull still
//   runs); "I" a reply from an older epoch, ignored.
// - The pull, after the send: "^3" a higher epoch heard, 3 records returned to held ("^0": none
//   had been acknowledged); "*3" a first epoch heard, 3 returned; "x" failed, unreachable; nothing
//   written: it heard the epoch the journal has, so changed nothing.
function result(code: string): SyncResult {
  const parts = /^(N|B|F|S|I|A(\d+)\/(\d+)(?:r(\d+))?)(?:\^(\d+)|\*(\d+)|(x))?$/.exec(code)
  if (!parts) throw new Error(`not a result: ${code}`)
  const [, send, sent, acknowledged, bySend, raised, first, pullFailed] = parts
  if (send === 'B') return { sync: 'busy' }
  if (send === 'F') return { sync: 'failed', reason: 'unreachable', pull: { pull: 'skipped' } }
  const pull: PullResult =
    raised !== undefined
      ? { pull: 'new-epoch', previous: 2, epoch: 3, returned: Number(raised) }
      : first !== undefined
        ? { pull: 'first-epoch', epoch: 2, returned: Number(first) }
        : pullFailed !== undefined
          ? { pull: 'failed', reason: 'unreachable' }
          : { pull: 'same-epoch', epoch: 2 }
  if (send === 'N') return { sync: 'nothing-to-send', pull }
  if (send === 'S') return { sync: 'failed', reason: 'unexpected-status', status: 503, pull }
  if (send === 'I') return { sync: 'ignored', sent: 100, replyEpoch: 1, epoch: 2, pull }
  return {
    sync: 'applied',
    sent: Number(sent),
    acknowledged: Number(acknowledged),
    unusable: 0,
    returned: Number(bySend ?? 0),
    epoch: 2,
    pull,
  }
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

describe('records returned to held', () => {
  // [the cycles' results, how many cycles the run makes]: each case's run goes on after every
  // cycle that returned a record, whatever its send did, and stops at the first that returned none
  // and was not a full batch with a record acknowledged.
  const goingOn: [string[], number][] = [
    [['N^1', 'A1/1'], 2],
    [['N^5', 'A5/5'], 2],
    [['S^1', 'S'], 2],
    [['A3/0^2', 'A5/5'], 2],
    [['A1/1r4', 'A4/4'], 2],
    [['A1/0r4', 'A5/0'], 2],
    [['I^3', 'N'], 2],
    [['N*2', 'A2/2'], 2],
    [['A50/50r50', 'A50/50'], 2],
    [['N^1', 'N^1', 'N'], 3],
    [['N^1', 'A1/1^1', 'A1/1'], 3],
    [['A2/2r3^4', 'A7/7'], 2],
    [['N^100', 'A100/100', 'N'], 3],
    [['N^150', 'A100/100', 'A50/50'], 3],
    [['N^1', 'F'], 2],
    [['N^1', 'B', 'A1/1'], 3],
    [['S^1', 'S^1', 'S^1', 'S'], 4],
    [['A100/0^100', 'A100/100', 'N'], 3],
    [['N^1', 'I'], 2],
    [['A99/99r1', 'N'], 2],
    [['A1/1*1', 'N'], 2],
    [['N^2', 'A2/1'], 2],
    [['A100/100', 'N^5', 'A5/5'], 3],
    [['A100/100', 'A100/100', 'S^200', 'A100/100', 'A100/100', 'N'], 6],
    [['N^1', 'N^1', 'N^1', 'N^1', 'N^1', 'N^1', 'N^1', 'N^1', 'N^1', 'N'], 10],
  ]
  it.each(goingOn.map(([codes, cycles]) => [codes.join(' '), codes, cycles] as const))(
    'a run goes on after a cycle that returned records to held, by its reply or its pull (%s)',
    async (_, codes, cycles) => {
      const { runs, counts } = scripted(codes)
      await runs.request()
      expect(counts.cycles).toBe(cycles)
    },
  )

  // [the cycles' results, how many cycles the run makes]: a first epoch heard counts as a higher one
  // does, for whatever it returned.
  const firstHeard: [string[], number][] = [
    [['N*1', 'N'], 2],
    [['N*1', 'A1/1'], 2],
    [['S*1', 'S'], 2],
    [['A1/0*1', 'A1/0'], 2],
    [['A5/5*3', 'A3/3'], 2],
    [['I*2', 'N'], 2],
    [['N*100', 'A100/100', 'N'], 3],
    [['N*1', 'N*1', 'N'], 3],
    [['N*1', 'S*1', 'A1/0*1', 'N'], 4],
    [['A99/99*1', 'A1/1'], 2],
    [['N*7', 'A7/7'], 2],
    [['N*2', 'F'], 2],
    [['N*2', 'B', 'N'], 3],
    [['S*4', 'Sx'], 2],
    [['N*1', 'A2/1'], 2],
    [['A100/100', 'N*1', 'N'], 3],
    [['N*3', 'I'], 2],
    [['A10/0*10', 'A10/10'], 2],
    [['N*1', 'N*0'], 2],
    [['N*5000', 'A100/100', 'A100/100', 'A1/1'], 4],
    [['N*1', 'N*1', 'N*1', 'N*1', 'N'], 5],
    [['S*1', 'A100/100', 'N'], 3],
    [['A1/1r1*1', 'N'], 2],
    [['N*50', 'A50/50'], 2],
    [['A2/2*2', 'A2/2*0'], 2],
  ]
  it.each(firstHeard.map(([codes, cycles]) => [codes.join(' '), codes, cycles] as const))(
    'a run goes on after a first epoch heard that returned records to held (%s)',
    async (_, codes, cycles) => {
      const { runs, counts } = scripted(codes)
      await runs.request()
      expect(counts.cycles).toBe(cycles)
    },
  )

  // [the cycles' results, how many cycles the run makes]: a new epoch that returned nothing, or a
  // pull that failed, ends a run as before.
  const nothingReturned: [string[], number][] = [
    [['N^0'], 1],
    [['S'], 1],
    [['S^0'], 1],
    [['Sx'], 1],
    [['Nx'], 1],
    [['A5/5^0'], 1],
    [['A5/5r0'], 1],
    [['A100/0^0'], 1],
    [['I^0'], 1],
    [['F'], 1],
    [['A1/1x'], 1],
    [['N*0'], 1],
    [['A50/50r0^0'], 1],
    [['A100/100', 'N^0'], 2],
    [['A100/100', 'Sx'], 2],
    [['N^1', 'N^0'], 2],
    [['N^1', 'S'], 2],
    [['A1/1r2', 'A2/2^0'], 2],
    [['S^3', 'Sx'], 2],
    [['A100/0x'], 1],
    [['A99/99^0'], 1],
    [['N^1', 'A3/0'], 2],
    [['Ix'], 1],
    [['A2/2*0'], 1],
    [['A100/100', 'A100/100', 'N^0'], 3],
  ]
  it.each(nothingReturned.map(([codes, cycles]) => [codes.join(' '), codes, cycles] as const))(
    'a cycle that returned nothing and was not a full batch acknowledged ends the run (%s)',
    async (_, codes, cycles) => {
      const { runs, counts } = scripted(codes)
      await runs.request()
      expect(counts.cycles).toBe(cycles)
    },
  )

  // Each pattern repeated for longer than the limit: every cycle returns records, so only the limit
  // stops the run.
  const returningForEver: string[][] = [
    ['N^1'],
    ['S^3'],
    ['A5/5r1'],
    ['A1/0^1'],
    ['I^2'],
    ['N*1'],
    ['A2/2r1^1'],
    ['A1/1r1'],
    ['N^100'],
    ['A100/0^100'],
    ['N^1', 'S^1'],
    ['A3/3r3', 'N^3'],
    ['N^1', 'A100/100'],
    ['S^2', 'A1/0r2'],
    ['I^1', 'N^1', 'S^1'],
    ['A100/100', 'A100/100', 'N^200'],
    ['N^7', 'A7/7r7'],
    ['A1/1^1', 'A1/1r1', 'N*1'],
    ['A99/99r1'],
    ['A100/1', 'N^1'],
    ['A50/50r50'],
    ['S^5', 'S^5', 'A5/0r5'],
    ['N^1', 'N^2', 'N^3', 'N^4'],
    ['A10/0^10', 'I^10'],
    ['N^5000'],
  ]
  it.each(returningForEver.map((pattern, i) => [`${i}: ${pattern.join(' ')}`, pattern] as const))(
    'a run whose every cycle returns records stops at the limit (%s)',
    async (_, pattern) => {
      const codes = Array.from({ length: agreedLimit + 20 }, (_, k) => pattern[k % pattern.length])
      const { runs, counts } = scripted(codes)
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
  await storeJournal(records.map((record) => [record, 'held']), null)
}

// `entries` stored straight into the journal, in that order, each held or acknowledged ("holds"),
// with `epoch` heard.
async function storeJournal(entries: [TestRecord, 'held' | 'acknowledged'][], epoch: number | null): Promise<void> {
  const database = await openJournal()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction([recordsStore, metaStore], 'readwrite')
      entries.forEach(([r, state], i) => {
        transaction.objectStore(recordsStore).add({
          id: r.id,
          order: i + 1,
          body: r.record.body,
          signature: r.record.signature,
          kind: r.kind,
          state: state === 'held' ? { state: 'held' } : { state: 'acknowledged', answer: { answer: 'holds' } },
        })
      })
      transaction.objectStore(metaStore).put(epoch, epochKey)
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

// The epoch the stand-in server gives the `pull`th pull (from 0), told the epoch of the last reply
// to a post (1 before any).
type Pulling = (pull: number, lastReplyEpoch: number) => number

// Stubs fetch with `answering`, and gives the ids of each post, as it is posted. A pull is
// answered with the epoch `pulling` gives; by default the epoch of the last reply to a post, as a
// server keeping to its own word would, so it changes nothing.
function serve(answering: Answering, pulling: Pulling = (_, last) => last): string[][] {
  const posts: string[][] = []
  let serverEpoch = 1
  let pulls = 0
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (new URL(url, 'http://device.test').pathname === '/api/v1/pull') {
      pulls += 1
      if (pulls > backstop) return json(500, {})
      return json(200, { meta: { epoch: pulling(pulls - 1, serverEpoch) } })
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

// --- A new epoch, on the real cycle -----------------------------------------------------------

// The sizes of the posts that send `held` records, in batches of at most 100.
function batches(held: number): number[] {
  return Array.from({ length: Math.ceil(held / 100) }, (_, i) => Math.min(100, held - i * 100))
}

describe('a new epoch, on the real cycle', () => {
  // Every record acknowledged at epoch 1, and a server at epoch 2 since a restore: the first cycle
  // has nothing to send, and its pull returns every record to held.
  const acknowledgedSizes = [1, 2, 5, 37, 50, 99, 100, 101, 150, 199, 200, 201, 250, 299, 300, 301, 350, 3, 7, 64, 120, 180, 260, 330, 345]
  async function heardAtPull(acknowledged: number): Promise<string[][]> {
    stubEnvironment()
    await storeJournal(backlog(acknowledged).map((record) => [record, 'acknowledged']), 1)
    const posts = serve(async (_, ids) => reply(ids, 'holds', 2), () => 2)
    await realRuns().request()
    return posts
  }

  it.each(acknowledgedSizes.map((n) => [n] as const))(
    'nothing to send, then a higher epoch at the pull: the same run sends every record again (%i acknowledged)',
    async (acknowledged) => {
      const posts = await heardAtPull(acknowledged)
      expect(posts.map((ids) => ids.length)).toEqual(batches(acknowledged))
    },
  )

  it.each(acknowledgedSizes.map((n) => [n] as const))(
    'nothing to send, then a higher epoch at the pull: the run ends with nothing held (%i acknowledged)',
    async (acknowledged) => {
      await heardAtPull(acknowledged)
      expect(await stillHeld()).toEqual([])
    },
  )

  // [acknowledged at epoch 1, then held]: the first post's reply comes from epoch 2, so it returns
  // every record acknowledged before to held, and the run sends them, first in journal order.
  const replied: [number, number][] = [
    [1, 1], [1, 5], [5, 1], [10, 10], [50, 49], [99, 1], [1, 99], [100, 1], [150, 1], [200, 5],
    [250, 50], [37, 3], [3, 37], [64, 20], [120, 80], [180, 2], [2, 180], [300, 1], [1, 150], [45, 45],
    [99, 99], [101, 1], [7, 7], [260, 10], [20, 260],
  ]
  it.each(replied.map(([acknowledged, held]) => [`${acknowledged} acknowledged, ${held} held`, acknowledged, held] as const))(
    'a reply from a higher epoch: the same run sends the records it returned to held (%s)',
    async (_, acknowledged, held) => {
      stubEnvironment()
      const records = backlog(acknowledged + held)
      await storeJournal(
        records.map((record, i) => [record, i < acknowledged ? 'acknowledged' : 'held']),
        1,
      )
      const posts = serve(async (_, ids) => reply(ids, 'holds', 2))
      await realRuns().request()
      const first = Math.min(held, 100)
      expect(posts.map((ids) => ids.length)).toEqual([first, ...batches(acknowledged + held - first)])
    },
  )

  // A server that raises its epoch at every pull: the `post`th reply (from 0) comes from the epoch
  // the journal heard last (1 at first), and the `pull`th pull says one higher than that reply.
  // Every cycle's pull returns what its send acknowledged, so only the limit stops the run.
  const raisingSizes = [1, 2, 3, 5, 10, 20, 37, 50, 64, 99, 100, 101, 120, 150, 180, 199, 200, 201, 250, 260, 299, 300, 330, 345, 350]
  it.each(raisingSizes.map((n) => [n] as const))(
    'a server raising its epoch at every pull is stopped by the limit (%i held)',
    async (held) => {
      stubEnvironment()
      await storeHeld(backlog(held))
      const posts = serve(
        async (post, ids) => reply(ids, 'holds', post + 1),
        (pull) => pull + 2,
      )
      await realRuns().request()
      expect(posts.length).toBe(agreedLimit)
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

describe('running, for the sync indicator', () => {
  // A run of one cycle that finds nothing to send, told to `onRunning`.
  function oneCycle(onRunning: (running: boolean) => void) {
    const counts = { cycles: 0 }
    const runs = createSyncRuns({
      cycle: async () => {
        counts.cycles += 1
        return result('N')
      },
      onRunning,
    })
    return { runs, counts }
  }

  it('is told a run started and then that it ended', async () => {
    const told: boolean[] = []
    const { runs } = oneCycle((running) => told.push(running))
    await runs.request()
    expect(told).toEqual([true, false])
  })

  it('is told once each way for requests made during a run', async () => {
    const told: boolean[] = []
    const { runs } = oneCycle((running) => told.push(running))
    const first = runs.request()
    void runs.request()
    void runs.request()
    await first
    expect(told).toEqual([true, false])
  })

  it('is told again for the next run', async () => {
    const told: boolean[] = []
    const { runs } = oneCycle((running) => told.push(running))
    await runs.request()
    await runs.request()
    expect(told).toEqual([true, false, true, false])
  })

  it('does not stop a run by throwing', async () => {
    const { runs, counts } = oneCycle(() => {
      throw new Error('indicator broke')
    })
    await runs.request()
    expect(counts.cycles).toBe(1)
  })

  it('does not make a run reject by throwing', async () => {
    const { runs } = oneCycle(() => {
      throw new Error('indicator broke')
    })
    await expect(runs.request()).resolves.toBeUndefined()
  })

  it('lets the next run start after throwing', async () => {
    const { runs, counts } = oneCycle(() => {
      throw new Error('indicator broke')
    })
    await runs.request()
    await runs.request()
    expect(counts.cycles).toBe(2)
  })
})
