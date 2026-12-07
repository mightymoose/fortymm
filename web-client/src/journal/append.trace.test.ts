/// <reference types="node" />
// Replays the fixed TLA+ trace set (requirements/tla/README.md, "Test traces") against the real
// save, `append` in append.ts, as the app calls it: its own Web Lock request, its check, its write
// and its return. Each context of the trace (tabs t1 to t3 and the service worker) is one call of
// `append`, held at the point the trace has reached through append's `pause` hook:
// - BeginCommit or BeginIntake calls append, which takes the append lock and stops once it holds
//   it. If the trace's next state says the commit needs the device key first, it stays there;
//   otherwise it goes on to check the record and stops;
// - CreateDeviceKey runs device-key.ts's own step for making the key (keptOrMade) while that call
//   of append holds the lock, then lets append check the record;
// - WriteEntry lets append write and stops it before it returns;
// - AppendReturns lets append return, and its result must be saved or already held;
// - Crash makes the pause reject, so append stops where it stands, as a dead context would.
// After every event the stored journal (each entry's id, order, kind, bytes, state and answer)
// and the number of device keys are compared with the trace's state. The traces, the case files
// and Node's own SHA-256 are the oracle; nothing expected comes from the code under test.
//
// What this checks: the order of the journal, each entry's state, and that taking in a record the
// journal holds leaves it alone. The in-memory IndexedDB cannot lose a committed write, so it says
// nothing about whole-record-or-nothing; the browser kill tests do (e2e/journal-kill*.spec.ts).
// Records are already signed (from the case files): signing comes in slice 2, so a commit here
// is a save of a record made elsewhere, and the key it makes signs nothing yet.
//
// The sync cycle is not built yet (slice 3). After an event of the cycle's that changes the
// journal (a reply applied, a newer epoch seen), a test-only writer sets the stored states to the
// trace's. From then on the trace's comparisons are still made and must still match, but they are
// counted apart and do not count towards the floors. The epoch and the unusable list are not
// compared until the cycle writes them.
import { readFileSync, readdirSync } from 'node:fs'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { keptOrMade } from '../device/device-key.ts'
import { append, type AppendResult, type SaveStep } from './append.ts'
import { openJournal, recordsStore, type StoredEntry } from './journal-database.ts'
import { readJournal, type RawEntry } from './journal-reader.ts'
import { goodOfKind, type TestRecord } from './test-records.ts'

const traceDirectory = '/traces'

type ModelKind = 'Score' | 'Request' | 'Grant' | 'Player' | 'Other'
type ModelEntry = { id: string; kind: 'Score' | 'Other'; state: 'Held' | 'Acknowledged'; answer: string }
type Step = {
  event: { action: string; context?: string; record?: string; appendStep?: string } & {
    records?: { id: string; kind: ModelKind }[]
  }
  state: {
    journal: ModelEntry[]
    keyStore: number
    contexts: { context: string; appendStep: string }[]
  }
}

// The behaviours counted, each the event a comparison followed.
const behaviours = {
  'a new record written as held at the end': 0,
  'a held record taken in again, left alone': 0,
  'an acknowledged record taken in again, left alone': 0,
  'the device key made inside the append lock': 0,
  'a save returning': 0,
  'a crash during a save, before its write': 0,
  'a crash during a save, after its write': 0,
}
type Behaviour = keyof typeof behaviours
type Tally = { comparisons: number; traces: number }
const tally = (): Record<Behaviour, Tally> =>
  Object.fromEntries(
    Object.keys(behaviours).map((b) => [b, { comparisons: 0, traces: 0 }]),
  ) as Record<Behaviour, Tally>
// Before the test-only writer first set the storage in a trace, and after.
const real = tally()
const afterWriter = tally()
const totals = { traces: 0, tracesWithWriter: 0, comparisons: 0, comparisonsAfterWriter: 0 }

// One context: a call of append, stopped at `at`.
type Context = {
  result: Promise<AppendResult>
  settled: boolean
  at?: SaveStep
  go?: () => void
  stop?: (error: Error) => void
}

const answers: Record<string, StoredEntry['state']> = {
  Holds: { state: 'acknowledged', answer: { answer: 'holds' } },
  Applied: { state: 'acknowledged', answer: { answer: 'applied' } },
  Refused: { state: 'acknowledged', answer: { answer: 'refused', reason: 0 } },
}

afterEach(() => {
  vi.unstubAllEnvs()
})

// The model's records r1 to r6 as real signed records of the kind each is, a different choice for
// each trace so the set covers many records.
function chooseRecords(trace: number, init: { id: string; kind: ModelKind }[]) {
  const chosen = new Map<string, TestRecord>()
  init.forEach(({ id, kind }, i) => {
    const pool = goodOfKind(kind.toLowerCase() as TestRecord['kind'] & string)
    chosen.set(id, pool[(trace * 7 + i * 13) % pool.length])
  })
  return chosen
}

async function keyCount(): Promise<number> {
  const names = (await indexedDB.databases()).map((database) => database.name)
  if (!names.includes('fortymm-device-key')) return 0
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('fortymm-device-key')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    if (!database.objectStoreNames.contains('keys')) return 0
    return await new Promise<number>((resolve, reject) => {
      const request = database.transaction('keys', 'readonly').objectStore('keys').count()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } finally {
    database.close()
  }
}

// A trace journal with each entry's fields in one order, so it compares as text.
function modelJournal(journal: ModelEntry[]): ModelEntry[] {
  return journal.map(({ id, kind, state, answer }) => ({ id, kind, state, answer }))
}

// The stored journal in the model's terms.
function asModel(stored: RawEntry[], names: Map<string, string>): ModelEntry[] {
  return stored.map((entry) => {
    const state = entry.state as StoredEntry['state']
    const answer =
      state.state === 'acknowledged'
        ? { holds: 'Holds', applied: 'Applied', refused: 'Refused' }[state.answer.answer]
        : 'None'
    return {
      id: names.get(entry.id) ?? entry.id,
      kind: entry.kind === 'score' ? 'Score' : 'Other',
      state: state.state === 'acknowledged' ? 'Acknowledged' : 'Held',
      answer,
    }
  })
}

// What the model does not say about each stored entry, against the case files: its place is 1 to
// n in order, its bytes are the record's as signed, and its kind is what records.json says.
function detailDifference(stored: RawEntry[], records: Map<string, TestRecord>): string | undefined {
  const byId = new Map([...records.values()].map((r) => [r.id, r]))
  for (const [i, entry] of stored.entries()) {
    const r = byId.get(entry.id)
    if (r === undefined) return `an entry for no record of the trace: ${entry.id}`
    if (entry.order !== i + 1) return `${entry.id} is in place ${entry.order}, not ${i + 1}`
    if (Buffer.compare(Buffer.from(entry.body), Buffer.from(r.record.body)) !== 0)
      return `${entry.id}: its body is not the record's`
    if (Buffer.compare(Buffer.from(entry.signature), Buffer.from(r.record.signature)) !== 0)
      return `${entry.id}: its signature is not the record's`
    if (entry.kind !== r.kind) return `${entry.id}: kind ${entry.kind}, not ${r.kind}`
  }
  return undefined
}

// The test-only writer: gives each stored entry the state the trace says. It never adds or
// removes an entry, so a trace whose journal holds an entry the real one does not still differs.
async function writeStates(journal: ModelEntry[], records: Map<string, TestRecord>) {
  const database = await openJournal()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(recordsStore, 'readwrite')
      const store = transaction.objectStore(recordsStore)
      for (const entry of journal) {
        const request = store.get(records.get(entry.id)!.id)
        request.onsuccess = () => {
          const stored = request.result as StoredEntry | undefined
          if (stored === undefined) return
          store.put({
            ...stored,
            state: entry.state === 'Held' ? { state: 'held' } : answers[entry.answer],
          })
        }
      }
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

// Waits a task at a time, at most `limit` tasks, until `done` is true. Gives whether it became so.
async function until(done: () => boolean, limit = 5000): Promise<boolean> {
  for (let i = 0; i < limit && !done(); i++) await new Promise((r) => setTimeout(r, 0))
  return done()
}

// Starts a save of `r` for a context, and waits until it holds the append lock.
async function begin(r: TestRecord): Promise<Context | string> {
  vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(r.environment))
  const context = { settled: false } as Context
  context.result = append(r.record, (step) => {
    context.at = step
    return new Promise<void>((go, stop) => {
      context.go = go
      context.stop = stop
    })
  })
  void context.result.finally(() => {
    context.settled = true
  })
  if (!(await until(() => context.at === 'locked' || context.settled))) {
    return 'append never got the append lock, which the trace says is free'
  }
  if (context.settled) {
    return `append returned before taking the lock: ${JSON.stringify(await context.result)}`
  }
  return context
}

// Lets a stopped save go on to its next pause, `to`.
async function goOn(context: Context, to: SaveStep): Promise<string | undefined> {
  const from = context.at
  context.at = undefined
  context.go!()
  if (!(await until(() => context.at === to || context.settled))) {
    return `append did not reach "${to}" after "${from}"`
  }
  if (context.settled) {
    return `append returned instead of reaching "${to}": ${JSON.stringify(await context.result)}`
  }
  return undefined
}

// Replays trace `n`, then stops every save still running, so a failed trace leaves no lock held.
async function replayAndStop(n: number): Promise<string | undefined> {
  const contexts = new Map<string, Context>()
  try {
    return await replay(n, contexts)
  } finally {
    for (const c of contexts.values()) {
      if (!c.settled) {
        c.stop?.(new Error('the trace ended'))
        await c.result
      }
    }
  }
}

// Replays trace `n`. Gives the first difference from the trace, or undefined.
async function replay(n: number, contexts: Map<string, Context>): Promise<string | undefined> {
  const steps = JSON.parse(readFileSync(`${traceDirectory}/trace-${n}.json`, 'utf8')) as Step[]
  const records = chooseRecords(n, steps[0].event.records!)
  const names = new Map([...records].map(([name, r]) => [r.id, name]))
  let wroteStates = false
  const seen = new Set<string>()
  totals.traces += 1

  for (const [index, { event, state }] of steps.entries()) {
    if (index === 0) continue
    const previous = steps[index - 1].state
    const fail = (why: string) => `step ${index} (${event.action}): ${why}`
    let behaviour: Behaviour | undefined
    const name = event.context
    switch (event.action) {
      case 'BeginCommit':
      case 'BeginIntake': {
        const started = await begin(records.get(event.record!)!)
        if (typeof started === 'string') return fail(started)
        contexts.set(name!, started)
        const step = state.contexts.find((c) => c.context === name)!.appendStep
        // With no key kept, a commit makes it first, still holding the lock.
        if (step === 'KeyNeeded') break
        const stopped = await goOn(started, 'checked')
        if (stopped !== undefined) return fail(stopped)
        break
      }
      case 'CreateDeviceKey': {
        const c = contexts.get(name!)!
        if (c.at !== 'locked') return fail('the save is not holding the lock for the key')
        const made = await keptOrMade()
        if (!made.ok) return fail(`no device key: ${made.reason}`)
        const stopped = await goOn(c, 'checked')
        if (stopped !== undefined) return fail(stopped)
        behaviour = 'the device key made inside the append lock'
        break
      }
      case 'WriteEntry': {
        const before = previous.journal.find((e) => e.id === event.record)
        behaviour =
          before === undefined
            ? 'a new record written as held at the end'
            : before.state === 'Held'
              ? 'a held record taken in again, left alone'
              : 'an acknowledged record taken in again, left alone'
        const stopped = await goOn(contexts.get(name!)!, 'written')
        if (stopped !== undefined) return fail(stopped)
        break
      }
      case 'AppendReturns': {
        const c = contexts.get(name!)!
        c.go!()
        const result = await c.result
        contexts.delete(name!)
        const id = records.get(event.record!)!.id
        if (!(result.ok && result.id === id)) {
          return fail(`the save returned ${JSON.stringify(result)}, not done`)
        }
        behaviour = 'a save returning'
        break
      }
      case 'Crash': {
        const c = contexts.get(name!)
        if (c !== undefined) {
          behaviour =
            event.appendStep === 'Written'
              ? 'a crash during a save, after its write'
              : 'a crash during a save, before its write'
          c.stop!(new Error('crashed'))
          const result = await c.result
          contexts.delete(name!)
          if (result.ok) return fail(`a crashed save reported ${JSON.stringify(result)}`)
        }
        break
      }
      default: {
        // An event of the sync cycle, the network or the server. Only a reply applied or a newer
        // epoch can change the journal; the writer stands in for the cycle when one did.
        const stored = asModel(await readJournal(), names)
        if (JSON.stringify(stored) !== JSON.stringify(modelJournal(state.journal))) {
          await writeStates(state.journal, records)
          if (!wroteStates) totals.tracesWithWriter += 1
          wroteStates = true
        }
      }
    }

    const raw = await readJournal()
    const stored = asModel(raw, names)
    if (JSON.stringify(stored) !== JSON.stringify(modelJournal(state.journal))) {
      return fail(
        `journal ${JSON.stringify(stored)}, trace ${JSON.stringify(modelJournal(state.journal))}`,
      )
    }
    const detail = detailDifference(raw, records)
    if (detail !== undefined) return fail(detail)
    const keys = await keyCount()
    if (keys !== state.keyStore) return fail(`${keys} device keys, trace ${state.keyStore}`)

    const counts = wroteStates ? afterWriter : real
    if (wroteStates) totals.comparisonsAfterWriter += 1
    else totals.comparisons += 1
    if (behaviour !== undefined) {
      counts[behaviour].comparisons += 1
      const key = `${wroteStates}:${behaviour}`
      if (!seen.has(key)) counts[behaviour].traces += 1
      seen.add(key)
    }
  }
  return undefined
}

const traces = readdirSync(traceDirectory)
  .map((file) => /^trace-(\d+)\.json$/.exec(file)?.[1])
  .filter((n) => n !== undefined)
  .map(Number)
  .sort((a, b) => a - b)

describe('the TLA+ trace set', () => {
  it('has the 5,000 traces', () => {
    expect(traces.length).toBe(5000)
  })

  it.each(traces)('trace %i: the journal and the device key match after every event', async (n) => {
    expect(await replayAndStop(n)).toBeUndefined()
  })

  // Each behaviour must be compared at least 20 times before the writer first set the storage.
  // The acknowledged record taken in again needs a reply applied first, so in the traces it is
  // only ever compared after the writer: it is reported here, and append.test.ts covers it with
  // stored acknowledged entries.
  it.each(
    (Object.keys(behaviours) as Behaviour[]).filter(
      (b) => b !== 'an acknowledged record taken in again, left alone',
    ),
  )('compares "%s" at least 20 times before the writer', (behaviour) => {
    expect(real[behaviour].comparisons).toBeGreaterThanOrEqual(20)
  })
})

afterAll(() => {
  const rows = (Object.keys(behaviours) as Behaviour[]).map((b) => ({
    behaviour: b,
    'traces (real)': real[b].traces,
    'comparisons (real)': real[b].comparisons,
    'traces (after writer)': afterWriter[b].traces,
    'comparisons (after writer)': afterWriter[b].comparisons,
  }))
  console.log(JSON.stringify({ totals, behaviours: rows }, null, 1))
})
