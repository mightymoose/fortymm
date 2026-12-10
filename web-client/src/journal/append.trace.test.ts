/// <reference types="node" />
// Replays the fixed TLA+ trace set (requirements/tla/README.md, "Test traces") against the real
// saves, as the app calls them: `append` (append.ts) for a record signed elsewhere, and `commit`
// (commit.ts) for a record this device signs, each with its own Web Lock request, key step,
// signing, check, write and return. Each context of the trace (tabs t1 to t3 and the service
// worker) is one call, held at the point the trace has reached through its `pause` hook:
// - BeginCommit of a record that is not a score is a real commit of a hello: it takes the append
//   lock and stops there. If the trace says the key is needed first it stays there; otherwise it
//   goes on to sign, and stops once signed. The bytes it signed become that record's, so a later
//   intake of it takes in the same bytes. Nothing builds a score yet, so a commit of a score is
//   stood in for by an intake of a score from the case files;
// - BeginIntake calls append, which takes the lock, checks the record, and stops;
// - CreateDeviceKey lets the commit make the key and sign (for a score's stand-in, device-key.ts's
//   key step is run in its lock);
// - WriteEntry lets it check and write, and stops it before it returns;
// - AppendReturns lets it return, and its result must be saved or already held;
// - Crash makes the pause reject, so the call stops where it stands, as a dead context would.
// After every event the stored journal (each entry's id, order, kind, bytes, state and answer)
// and the number of device keys are compared with the trace's state. The traces, the case files,
// the core's real functions and Node's own SHA-256 are the oracle; nothing expected comes from the
// code under test.
//
// What this checks: the order of the journal, each entry's state, that taking in a record the
// journal holds leaves it alone, one key made inside the lock, and that a commit killed after
// signing leaves nothing. The in-memory IndexedDB cannot lose a committed write, so it says
// nothing about whole-record-or-nothing; the browser kill tests do (e2e/journal-kill*.spec.ts).
//
// The sync cycle's events drive the real cycle (sync.ts, `syncCycle`, as the app calls it, with
// the model's batch of 2), one call per context, held at the point the trace has reached through
// its `pause` hook, and a stubbed fetch that stands in for the api:
// - StartCycle starts it: it takes the sync lock (only if free) and stops;
// - SendParcel lets it read the journal, pack and post. What it posted must be the trace's
//   parcel, in its order, with the trace's epoch (none for the model's 0). The post stays open;
// - NothingToSend lets it read the journal and find nothing held;
// - ReceiveResponse answers the open post with the trace's response, its answers by record id in
//   a shuffled order, and lets the cycle check and apply it. Its result must be the reply applied,
//   or ignored when the reply's epoch is lower than the journal's;
// - AbandonFetch fails the open post, as a network failure would, and the cycle skips its pull;
// - after NothingToSend and ReceiveResponse the cycle goes on to its pull, still holding the sync
//   lock. The model's pull, PullSeesEpoch, is a step of its own that any context may take at any
//   time, so it is matched to the real pull where one fits:
//   - if the next PullSeesEpoch is this context's, and nothing before it needs the sync lock or
//     ends this context's cycle, the cycle waits at its pull until then; the stand-in answers that
//     pull with the trace's server epoch, and the result must be the send's, then the new epoch
//     with every record acknowledged before and held after counted as returned;
//   - otherwise the pull is answered now: with the server's epoch when that is the journal's (the
//     result must say the same epoch), and 503 when it is higher or the journal has none (the
//     result must say so), so the pull never takes an epoch the trace does not;
// - a PullSeesEpoch with nothing held, no cycle running and the sync lock free is a whole real
//   cycle: nothing to send, then the pull, answered with the trace's server epoch;
// - Crash stops it where it stands.
// Two events are not built yet, or cannot be, and a test-only writer stands in for them, setting
// the stored states and epoch to the trace's: a sync lock taken over from a frozen tab (from that
// event on, both contexts' cycles are the writer's, and the frozen tab's real cycle is stopped),
// and a PullSeesEpoch while something is held or a cycle is running: the real pull runs only in a
// cycle, after its send, which would change the journal, under the lock, which is taken.
// Comparisons after the writer first set the storage are counted apart.
// Cycle behaviours are counted only for real cycles. After every event the epoch and the list of
// records whose answer could not be used (always empty: the model never gives a record an answer
// its kind never gets) are compared too.
//
// A commit of a request or a signature on a grant is a real commit of a hello, as for any record
// this device signs that is not a score. A hello is not a request, so the stand-in api answers it
// as the server answers such a record: "holds" where the trace says applied or refused (a retry
// later stays one). Its state, held or acknowledged, is compared exactly; only the name of its
// answer is read as the trace's.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { loadCore } from '../core/load-core.ts'
import { syncCycle, type PullResult, type SyncResult, type SyncStep } from './sync.ts'
import { seeded, shuffled } from './sync-cases.ts'
import { append, type AppendResult } from './append.ts'
import { keptOrMade } from '../device/device-key.ts'
import {
  commit,
  webCryptoSign,
  type CommitResult,
  type CommitStep,
  type Sign,
} from './commit.ts'
import {
  epochKey,
  journalDatabase,
  metaStore,
  openJournal,
  readMeta,
  recordsStore,
  type JournalMeta,
  type StoredEntry,
} from './journal-database.ts'
import { readJournal, type RawEntry } from './journal-reader.ts'
import { goodOfKind, type TestRecord } from './test-records.ts'

const traceDirectory = '/traces'
// The environment the replay's own commits are made in (compose's, for every build).
const commitEnvironment = 3

type ModelKind = 'Score' | 'Request' | 'Grant' | 'Player' | 'Other'
type ModelEntry = { id: string; kind: 'Score' | 'Other'; state: 'Held' | 'Acknowledged'; answer: string }
type ModelResponse = {
  records: string[]
  to: string
  epoch: number
  answers: { id: string; answer: string }[]
}
type Step = {
  event: {
    action: string
    context?: string
    record?: string
    appendStep?: string
    cycleStep?: string
    from?: string
    parcel?: string[]
    response?: ModelResponse
  } & {
    records?: { id: string; kind: ModelKind }[]
  }
  state: {
    journal: ModelEntry[]
    keyStore: number
    journalEpoch: number
    serverEpoch: number
    syncLockHolder: string
    contexts: { context: string; appendStep: string; cycleStep: string }[]
  }
}

// The model's batch (requirements/tla/JournalSim.cfg, Batch).
const modelBatch = 2

// The behaviours counted, each the event a comparison followed.
const behaviours = {
  'a new record written as held at the end': 0,
  'a new hello, committed here, written as held at the end': 0,
  'a held record taken in again, left alone': 0,
  'an acknowledged record taken in again, left alone': 0,
  'the device key made by a commit, inside the append lock': 0,
  'a save returning': 0,
  'a commit returning': 0,
  'a crash during a save, before its write': 0,
  'a crash during a commit, after signing': 0,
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
const totals = {
  traces: 0,
  tracesWithWriter: 0,
  comparisons: 0,
  comparisonsAfterWriter: 0,
  // Real commits of a hello started, and those that were written.
  commitsStarted: 0,
  commitsWritten: 0,
  // Real cycles started, and the cycle events the writer stood in for.
  cyclesStarted: 0,
  writerCycleEvents: 0,
  // The PullSeesEpoch events the writer stood in for (something held, or a cycle running).
  pullsByWriter: 0,
}

// The behaviours of real cycles counted, each the event a comparison followed. Real cycles only,
// whether or not the writer set the storage earlier in the trace.
const cycleBehaviours = {
  'a cycle taking the sync lock': 0,
  'a cycle posting its batch': 0,
  'a cycle with nothing to send': 0,
  'a reply applied: the first epoch the journal hears': 0,
  'a reply applied: the epoch the journal has heard': 0,
  'a reply applied: a higher epoch than the journal has heard (a restore)': 0,
  'a reply from a lower epoch, ignored': 0,
  'a cycle giving up on its post': 0,
  'a crash during a cycle, before it posts': 0,
  'a crash during a cycle, with its post open': 0,
  'a pull hearing the epoch the journal has': 0,
  "a cycle's pull hearing a higher epoch, after its send": 0,
  'a cycle with nothing held, its pull hearing a higher epoch': 0,
}
type CycleBehaviour = keyof typeof cycleBehaviours
const cycleCounts = Object.fromEntries(
  Object.keys(cycleBehaviours).map((b) => [b, { comparisons: 0, traces: 0 }]),
) as Record<CycleBehaviour, Tally>
// Accepted as fewer than 20 traces for now (requirements/tla/README.md: a restore is mostly heard
// through the pull); 25 unit cases each cover them (sync.test.ts), and traces come with the pull.
const fewerThan20: CycleBehaviour[] = [
  'a reply applied: a higher epoch than the journal has heard (a restore)',
  'a reply from a lower epoch, ignored',
]

// One context's sync cycle. A real one is a call of syncCycle stopped at `at`, or waiting on its
// open post; one the writer stands in for has no call.
type Cycle = {
  real: boolean
  result?: Promise<SyncResult>
  settled: boolean
  at?: SyncStep
  go?: () => void
  stop?: (error: Error) => void
  post?: OpenPost
  // Set while the cycle waits at its pull for the trace's PullSeesEpoch: the check of its send.
  awaitingPull?: (result: SyncResult) => string | undefined
}
// A post the stubbed fetch holds open: what was posted, and how to answer it.
type OpenPost = {
  query: string
  ids: string[]
  answer: (response: Response) => void
  fail: (error: Error) => void
}
// The post a cycle has just made, until its context takes it.
let lastPost: OpenPost | undefined
// The epoch the stand-in api gives the next pull, or none: then it answers 503.
let pullEpoch: number | undefined

// One context: a call of append or commit, stopped at `at`. `record` is the trace's name for its
// record; `commit` marks a real commit.
type Context = {
  result: Promise<AppendResult | CommitResult>
  record?: string
  commit?: boolean
  settled: boolean
  at?: CommitStep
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
  vi.unstubAllGlobals()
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

// The stored epoch and list; none and empty while the journal does not exist yet.
async function readStoredMeta(): Promise<JournalMeta> {
  const names = (await indexedDB.databases()).map((database) => database.name)
  if (!names.includes(journalDatabase)) return { epoch: null, unusable: [] }
  const database = await openJournal()
  try {
    return await readMeta(database)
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

// The test-only writer: gives each stored entry the state the trace says, and the journal the
// trace's epoch. It never adds or removes an entry, so a trace whose journal holds an entry the
// real one does not still differs.
async function writeStates(
  journal: ModelEntry[],
  epoch: number,
  records: Map<string, TestRecord>,
) {
  const database = await openJournal()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction([recordsStore, metaStore], 'readwrite')
      transaction.objectStore(metaStore).put(epoch === 0 ? null : epoch, epochKey)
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

// Starts a real commit of a hello for a context (commit.ts, as the app calls it), and waits until
// it holds the append lock. `signed` is told the record once it is signed: its body, and the
// signature as stored (the core's own conversion of what WebCrypto gave), with its id taken here
// with Node's SHA-256.
async function beginCommit(signed: (r: TestRecord) => void): Promise<Context | string> {
  vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(commitEnvironment))
  const core = await loadCore()
  const sign: Sign = async (key, body) => {
    const signature = await webCryptoSign(key, body)
    signed({
      name: 'committed',
      record: { body, signature: core.stored_signature(signature) },
      id: createHash('sha256').update(body).digest('hex'),
      environment: commitEnvironment,
      kind: 'other',
    } as TestRecord)
    return signature
  }
  const context = { settled: false } as Context
  context.result = commit(
    { kind: 'hello' },
    {
      sign,
      pause: (step) => {
        context.at = step
        return new Promise<void>((go, stop) => {
          context.go = go
          context.stop = stop
        })
      },
    },
  )
  void context.result.finally(() => {
    context.settled = true
  })
  if (!(await until(() => context.at === 'locked' || context.settled))) {
    return 'commit never got the append lock, which the trace says is free'
  }
  if (context.settled) {
    return `commit returned before taking the lock: ${JSON.stringify(await context.result)}`
  }
  return context
}

// Lets a stopped save go on to its next pause, `to`.
async function goOn(context: Context, to: CommitStep): Promise<string | undefined> {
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

// The api's attributes for each of the model's answers. The model gives no reason for a refusal.
const modelAttributes: Record<string, { answer: string; reason?: number }> = {
  Holds: { answer: 'holds' },
  Applied: { answer: 'applied' },
  Refused: { answer: 'refused', reason: 0 },
  RetryLater: { answer: 'retry_later' },
}

// Stubs fetch as the api: each post is unpacked with the core, its records named by Node's own
// SHA-256 of their bodies, and held open for the trace to answer or fail.
async function stubApi() {
  const core = await loadCore()
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (new URL(url, 'http://device.test').pathname === '/api/v1/pull') {
      if (pullEpoch === undefined) return new Response('{}', { status: 503 })
      return new Response(JSON.stringify({ meta: { epoch: pullEpoch } }), { status: 200 })
    }
    const parcel = core.unpack(new Uint8Array(await (init.body as Blob).arrayBuffer()))
    return new Promise<Response>((answer, fail) => {
      lastPost = {
        query: new URL(url, 'http://device.test').search,
        ids: parcel.records.map((r) => createHash('sha256').update(r.body).digest('hex')),
        answer,
        fail,
      }
    })
  })
}

// Starts a real sync cycle for a context, as the app calls it but with the model's batch, and
// waits until it holds the sync lock.
async function startCycle(): Promise<Cycle | string> {
  vi.stubEnv('VITE_FORTYMM_ENVIRONMENT', String(commitEnvironment))
  const cycle: Cycle = { real: true, settled: false }
  cycle.result = syncCycle({
    limit: modelBatch,
    pause: (step) => {
      cycle.at = step
      return new Promise<void>((go, stop) => {
        cycle.go = go
        cycle.stop = stop
      })
    },
  })
  void cycle.result.finally(() => {
    cycle.settled = true
  })
  if (!(await until(() => cycle.at === 'locked' || cycle.settled))) {
    return 'the cycle never took the sync lock, which the trace says is free'
  }
  if (cycle.settled) {
    return `the cycle returned before taking the lock: ${JSON.stringify(await cycle.result)}`
  }
  return cycle
}

// Lets a stopped cycle go on to its next pause, `to`.
async function cycleOn(cycle: Cycle, to: SyncStep): Promise<string | undefined> {
  const from = cycle.at
  cycle.at = undefined
  cycle.go!()
  if (!(await until(() => cycle.at === to || cycle.settled))) {
    return `the cycle did not reach "${to}" after "${from}"`
  }
  if (cycle.settled) {
    return `the cycle returned instead of reaching "${to}": ${JSON.stringify(await cycle.result)}`
  }
  return undefined
}

// The pull of every cycle that got a reply or had nothing to send: the stand-in's 503.
const pullAnswered503: PullResult = { pull: 'failed', reason: 'unexpected-status', status: 503 }

// Waits until a cycle whose send is over has reached its pull.
async function atPull(cycle: Cycle): Promise<string | undefined> {
  if (!(await until(() => cycle.at === 'sent' || cycle.settled))) return 'the cycle never reached its pull'
  if (cycle.settled) return `the cycle ended before its pull: ${JSON.stringify(await cycle.result)}`
  return undefined
}

// Lets a cycle whose send is over go on through its pull to its end, the pull answered with
// `epoch` (503 for none), and gives its result. A pull that heard an epoch pauses once more
// ('pulled'), before it reads the journal: it is let go on from there too.
async function endCycle(cycle: Cycle, epoch?: number): Promise<SyncResult | string> {
  const reached = await atPull(cycle)
  if (reached !== undefined) return reached
  pullEpoch = epoch
  cycle.at = undefined
  cycle.go!()
  try {
    if (!(await until(() => cycle.at === 'pulled' || cycle.settled))) return 'the cycle never ended its pull'
    if (!cycle.settled) {
      cycle.at = undefined
      cycle.go!()
    }
    return await cycle.result!
  } finally {
    pullEpoch = undefined
  }
}

// How a cycle's pull is answered when the trace has no PullSeesEpoch for it: with the server's
// epoch when that is the journal's after the send (it changes nothing, as the trace says), else 503,
// so the pull never takes an epoch the trace does not. The model's pull never takes the first epoch.
function plainPull(state: Step['state']): { epoch?: number; expected: PullResult } {
  if (state.journalEpoch !== 0 && state.serverEpoch === state.journalEpoch) {
    return { epoch: state.serverEpoch, expected: { pull: 'same-epoch', epoch: state.serverEpoch } }
  }
  return { expected: pullAnswered503 }
}

// The step at which the trace has context `name` take PullSeesEpoch through the pull of the cycle
// whose send ended at step `from`, or undefined: the first PullSeesEpoch after `from`, if it is
// this context's and nothing before it needs the sync lock (the real cycle still holds it, waiting
// at its pull) or ends this context's cycle another way.
function pullOfCycle(steps: Step[], from: number, name: string): number | undefined {
  for (let k = from + 1; k < steps.length; k++) {
    const { action, context } = steps[k].event
    if (action === 'PullSeesEpoch') return context === name ? k : undefined
    if (action === 'StartCycle' || action === 'TakeOverLock') return undefined
    if (context === name && ['Crash', 'Freeze', 'SendParcel', 'AbandonFetch', 'NothingToSend', 'ReceiveResponse'].includes(action)) {
      return undefined
    }
  }
  return undefined
}

// The pull's part of a cycle's result (a busy cycle has none).
function pullOf(result: SyncResult): PullResult | undefined {
  return result.sync === 'busy' ? undefined : result.pull
}

// What a pull hearing a higher epoch at step `previous` -> `state` must give: the records
// acknowledged before and held after, counted from the trace.
function heardHigher(previous: Step['state'], state: Step['state']): PullResult {
  const before = new Map(previous.journal.map((entry) => [entry.id, entry.state]))
  const returned = state.journal.filter((entry) => entry.state === 'Held' && before.get(entry.id) === 'Acknowledged').length
  return { pull: 'new-epoch', previous: previous.journalEpoch, epoch: state.journalEpoch, returned }
}

// Stops a real cycle where it stands, as a context that died: its open post fails, or its pause
// rejects. Gives its result, which must never be a reply applied.
async function stopCycle(cycle: Cycle): Promise<SyncResult | undefined> {
  if (!cycle.real || cycle.settled) return undefined
  // Stopped at a pause (its post may be long answered), or waiting on its open post.
  if (cycle.at !== undefined || cycle.post === undefined) cycle.stop?.(new Error('the context died'))
  else cycle.post.fail(new Error('the context died'))
  return cycle.result
}

// Replays trace `n`, then stops every save and cycle still running, so a failed trace leaves no
// lock held.
async function replayAndStop(n: number): Promise<string | undefined> {
  const contexts = new Map<string, Context>()
  const cycles = new Map<string, Cycle>()
  lastPost = undefined
  await stubApi()
  try {
    return await replay(n, contexts, cycles)
  } finally {
    for (const c of contexts.values()) {
      if (!c.settled) {
        c.stop?.(new Error('the trace ended'))
        await c.result
      }
    }
    for (const cycle of cycles.values()) await stopCycle(cycle)
  }
}

// Replays trace `n`. Gives the first difference from the trace, or undefined.
async function replay(
  n: number,
  contexts: Map<string, Context>,
  cycles: Map<string, Cycle>,
): Promise<string | undefined> {
  const steps = JSON.parse(readFileSync(`${traceDirectory}/trace-${n}.json`, 'utf8')) as Step[]
  const records = chooseRecords(n, steps[0].event.records!)
  const names = new Map([...records].map(([name, r]) => [r.id, name]))
  // What each model record is: its kind, and the bytes its first real commit signed, if any.
  const kindOf = new Map(steps[0].event.records!.map(({ id, kind }) => [id, kind]))
  const committed = new Map<string, TestRecord>()
  const recordOf = (name: string) => committed.get(name) ?? records.get(name)!
  const everyRecord = () => new Map([...records.keys()].map((name) => [name, recordOf(name)]))
  let wroteStates = false
  const seen = new Set<string>()
  totals.traces += 1
  const random = seeded(n)
  // The writer stands in for the cycle at this step.
  // The trace's journal with each committed hello's answer as the server gives a hello (see the top).
  const served = (journal: ModelEntry[]) =>
    journal.map((entry) =>
      committed.has(entry.id) && (entry.answer === 'Applied' || entry.answer === 'Refused')
        ? { ...entry, answer: 'Holds' }
        : entry,
    )
  const writer = async (journal: ModelEntry[], epoch: number) => {
    await writeStates(served(journal), epoch, everyRecord())
    if (!wroteStates) totals.tracesWithWriter += 1
    wroteStates = true
    totals.writerCycleEvents += 1
  }

  for (const [index, { event, state }] of steps.entries()) {
    if (index === 0) continue
    const previous = steps[index - 1].state
    const fail = (why: string) => `step ${index} (${event.action}): ${why}`
    let behaviour: Behaviour | undefined
    let cycleBehaviour: CycleBehaviour | undefined
    // A second behaviour of the same step: the pull of a cycle whose send ended here.
    let pullBehaviour: CycleBehaviour | undefined
    // The send of `cycle` ended at this step. If the trace has this context take PullSeesEpoch
    // through this cycle's pull (pullOfCycle), the cycle waits at its pull, still holding the sync
    // lock, and `checkSend` is kept for then. Otherwise its pull is answered now (plainPull), and
    // the whole result is checked.
    const afterSend = async (
      cycle: Cycle,
      checkSend: (result: SyncResult) => string | undefined,
    ): Promise<string | undefined> => {
      if (pullOfCycle(steps, index, name!) !== undefined) {
        const reached = await atPull(cycle)
        if (reached !== undefined) return reached
        cycle.awaitingPull = checkSend
        cycles.set(name!, cycle)
        return undefined
      }
      const pull = plainPull(state)
      const result = await endCycle(cycle, pull.epoch)
      if (typeof result === 'string') return result
      const send = checkSend(result)
      if (send !== undefined) return send
      if (JSON.stringify(pullOf(result)) !== JSON.stringify(pull.expected)) {
        return `the pull gave ${JSON.stringify(pullOf(result))}, not ${JSON.stringify(pull.expected)}`
      }
      if (pull.epoch !== undefined) pullBehaviour = 'a pull hearing the epoch the journal has'
      return undefined
    }
    const name = event.context
    const cycle = name === undefined ? undefined : cycles.get(name)
    switch (event.action) {
      case 'BeginCommit':
      case 'BeginIntake': {
        const step = state.contexts.find((c) => c.context === name)!.appendStep
        const own = event.action === 'BeginCommit' && kindOf.get(event.record!) !== 'Score'
        let started: Context | string
        if (own) {
          // A record this device signs: a real commit, of a hello.
          const r = event.record!
          started = await beginCommit((signed) => {
            committed.set(r, signed)
            names.set(signed.id, r)
          })
          if (typeof started === 'string') return fail(started)
          started.commit = true
          totals.commitsStarted += 1
        } else {
          // A record signed elsewhere, or a score this device signed (nothing builds a score
          // yet): its case-file bytes are taken in.
          started = await begin(recordOf(event.record!))
          if (typeof started === 'string') return fail(started)
        }
        started.record = event.record!
        contexts.set(name!, started)
        // With no key kept, a commit makes it first, still holding the lock.
        if (step === 'KeyNeeded') break
        const stopped = await goOn(started, own ? 'signed' : 'checked')
        if (stopped !== undefined) return fail(stopped)
        break
      }
      case 'CreateDeviceKey': {
        const c = contexts.get(name!)!
        if (c.at !== 'locked') return fail('the save is not holding the lock for the key')
        if (c.commit) {
          // The commit makes the key itself, then signs.
          const stopped = await goOn(c, 'signed')
          if (stopped !== undefined) return fail(stopped)
          behaviour = 'the device key made by a commit, inside the append lock'
        } else {
          // A score commit stood in for by an intake: the key step is run for it, in its lock.
          const made = await keptOrMade()
          if (!made.ok) return fail(`no device key: ${made.reason}`)
          const stopped = await goOn(c, 'checked')
          if (stopped !== undefined) return fail(stopped)
        }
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
        if (contexts.get(name!)!.commit && before === undefined) {
          behaviour = 'a new hello, committed here, written as held at the end'
        }
        const c = contexts.get(name!)!
        if (c.commit) {
          const checked = await goOn(c, 'checked')
          if (checked !== undefined) return fail(checked)
        }
        const stopped = await goOn(c, 'written')
        if (stopped !== undefined) return fail(stopped)
        if (c.commit) totals.commitsWritten += 1
        break
      }
      case 'AppendReturns': {
        const c = contexts.get(name!)!
        c.go!()
        const result = await c.result
        contexts.delete(name!)
        const id = recordOf(event.record!).id
        if (!(result.ok && result.id === id)) {
          return fail(`the save returned ${JSON.stringify(result)}, not done`)
        }
        behaviour = c.commit ? 'a commit returning' : 'a save returning'
        break
      }
      case 'Crash': {
        const c = contexts.get(name!)
        if (c !== undefined) {
          behaviour =
            event.appendStep === 'Written'
              ? 'a crash during a save, after its write'
              : c.commit && c.at === 'signed'
                ? 'a crash during a commit, after signing'
                : 'a crash during a save, before its write'
          c.stop!(new Error('crashed'))
          const result = await c.result
          contexts.delete(name!)
          if (result.ok) return fail(`a crashed save reported ${JSON.stringify(result)}`)
          // A commit killed before its write left nothing: no later event takes its record in.
          if (c.commit && event.appendStep !== 'Written') committed.delete(c.record!)
        }
        // The context's cycle dies with it.
        if (cycle !== undefined) {
          if (cycle.real) {
            cycleBehaviour =
              cycle.post !== undefined
                ? 'a crash during a cycle, with its post open'
                : 'a crash during a cycle, before it posts'
            const result = await stopCycle(cycle)
            if (result?.sync === 'applied' || result?.sync === 'ignored') {
              return fail(`a crashed cycle reported ${JSON.stringify(result)}`)
            }
          }
          cycles.delete(name!)
        }
        break
      }
      case 'StartCycle': {
        const started = await startCycle()
        if (typeof started === 'string') return fail(started)
        cycles.set(name!, started)
        totals.cyclesStarted += 1
        cycleBehaviour = 'a cycle taking the sync lock'
        break
      }
      case 'TakeOverLock': {
        // Not built yet: the frozen tab's real cycle is stopped, and the writer stands in for
        // both contexts' cycles from here on.
        const from = cycles.get(event.from!)
        if (from !== undefined) await stopCycle(from)
        cycles.set(event.from!, { real: false, settled: true })
        cycles.set(name!, { real: false, settled: false })
        break
      }
      case 'SendParcel': {
        if (cycle === undefined) return fail('no cycle is running')
        if (!cycle.real) break
        const batched = await cycleOn(cycle, 'batched')
        if (batched !== undefined) return fail(batched)
        lastPost = undefined
        cycle.at = undefined
        cycle.go!()
        if (!(await until(() => lastPost !== undefined || cycle.settled)) || cycle.settled) {
          return fail(`the cycle did not post: ${JSON.stringify(cycle.settled ? await cycle.result : 'still waiting')}`)
        }
        cycle.post = lastPost
        lastPost = undefined
        const posted = cycle.post!.ids.map((id) => names.get(id) ?? id)
        if (JSON.stringify(posted) !== JSON.stringify(event.parcel)) {
          return fail(`posted ${JSON.stringify(posted)}, trace ${JSON.stringify(event.parcel)}`)
        }
        const query = previous.journalEpoch === 0 ? '' : `?epoch=${previous.journalEpoch}`
        if (cycle.post!.query !== query) {
          return fail(`posted with "${cycle.post!.query}", trace's epoch ${previous.journalEpoch}`)
        }
        cycleBehaviour = 'a cycle posting its batch'
        break
      }
      case 'NothingToSend': {
        if (cycle === undefined) return fail('no cycle is running')
        cycles.delete(name!)
        if (!cycle.real) break
        cycle.at = undefined
        cycle.go!()
        const ended = await afterSend(cycle, (result) =>
          result.sync === 'nothing-to-send' ? undefined : `the cycle returned ${JSON.stringify(result)}, not nothing to send`,
        )
        if (ended !== undefined) return fail(ended)
        cycleBehaviour = 'a cycle with nothing to send'
        break
      }
      case 'ReceiveResponse': {
        if (cycle === undefined) return fail('no cycle is running')
        cycles.delete(name!)
        const response = event.response!
        if (!cycle.real) {
          await writer(state.journal, state.journalEpoch)
          break
        }
        const data = shuffled(response.answers, random).map(({ id, answer }) => ({
          type: 'record',
          id: recordOf(id).id,
          // A committed hello stands in for a request or a grant signature (see the top).
          attributes:
            committed.has(id) && answer !== 'RetryLater' ? modelAttributes.Holds : modelAttributes[answer],
        }))
        cycle.post!.answer(
          new Response(JSON.stringify({ data, meta: { stamp: '0'.repeat(16), epoch: response.epoch } }), {
            status: 200,
          }),
        )
        if (!(await until(() => cycle.at === 'replied' || cycle.settled)) || cycle.settled) {
          return fail(`the cycle did not take the reply: ${JSON.stringify(cycle.settled ? await cycle.result : 'still waiting')}`)
        }
        cycle.at = undefined
        cycle.go!()
        const known = previous.journalEpoch
        const lower = known !== 0 && response.epoch < known
        const epochAfter = state.journalEpoch
        const ended = await afterSend(cycle, (result) =>
          result.sync === (lower ? 'ignored' : 'applied') && result.epoch === epochAfter
            ? undefined
            : `the cycle returned ${JSON.stringify(result)}`,
        )
        if (ended !== undefined) return fail(ended)
        cycleBehaviour = lower
          ? 'a reply from a lower epoch, ignored'
          : known === 0
            ? 'a reply applied: the first epoch the journal hears'
            : response.epoch === known
              ? 'a reply applied: the epoch the journal has heard'
              : 'a reply applied: a higher epoch than the journal has heard (a restore)'
        break
      }
      case 'AbandonFetch': {
        if (cycle === undefined) return fail('no cycle is running')
        cycles.delete(name!)
        if (!cycle.real) break
        cycle.post!.fail(new TypeError('fetch failed'))
        // A cycle that goes on to its pull stops at "sent" instead of ending: a difference, not a
        // wait for ever (the cleanup stops it).
        if (!(await until(() => cycle.settled || cycle.at !== undefined))) {
          return fail('the cycle neither ended nor paused after giving up on its post')
        }
        if (!cycle.settled) return fail(`the cycle went on to "${cycle.at}" after giving up on its post`)
        const result = await cycle.result!
        if (!(result.sync === 'failed' && result.reason === 'unreachable' && result.pull.pull === 'skipped')) {
          return fail(`the cycle returned ${JSON.stringify(result)}, not unreachable`)
        }
        cycleBehaviour = 'a cycle giving up on its post'
        break
      }
      case 'PullSeesEpoch': {
        const expected = heardHigher(previous, state)
        // The pull of this context's cycle, waiting since its send ended (afterSend).
        if (cycle?.awaitingPull !== undefined) {
          cycles.delete(name!)
          const result = await endCycle(cycle, state.journalEpoch)
          if (typeof result === 'string') return fail(result)
          const send = cycle.awaitingPull(result)
          if (send !== undefined) return fail(send)
          if (JSON.stringify(pullOf(result)) !== JSON.stringify(expected)) {
            return fail(`the pull gave ${JSON.stringify(pullOf(result))}, not ${JSON.stringify(expected)}`)
          }
          cycleBehaviour = "a cycle's pull hearing a higher epoch, after its send"
          break
        }
        // Nothing held and no cycle running: a whole real cycle, which has nothing to send, then
        // pulls, as a run asked for by a trigger does.
        const free =
          previous.syncLockHolder === 'None' &&
          previous.contexts.every((c) => c.cycleStep === 'Idle') &&
          !previous.journal.some((entry) => entry.state === 'Held') &&
          (cycle === undefined || (!cycle.real && cycle.settled))
        if (free) {
          const started = await startCycle()
          if (typeof started === 'string') return fail(started)
          totals.cyclesStarted += 1
          started.at = undefined
          started.go!()
          const result = await endCycle(started, state.journalEpoch)
          if (typeof result === 'string') return fail(result)
          if (result.sync !== 'nothing-to-send' || JSON.stringify(result.pull) !== JSON.stringify(expected)) {
            return fail(`the cycle returned ${JSON.stringify(result)}, not nothing to send and ${JSON.stringify(expected)}`)
          }
          cycleBehaviour = 'a cycle with nothing held, its pull hearing a higher epoch'
          break
        }
        // Something held, or a cycle running: no real cycle pulls here (its send would change the
        // journal, or the lock is taken), so the writer stands in.
        await writer(state.journal, state.journalEpoch)
        totals.pullsByWriter += 1
        break
      }
      default:
        // An event of the network, the server, or a frozen or thawed tab: nothing on the device
        // changes.
        break
    }

    const raw = await readJournal()
    const stored = asModel(raw, names)
    const expected = modelJournal(served(state.journal))
    if (JSON.stringify(stored) !== JSON.stringify(expected)) {
      return fail(`journal ${JSON.stringify(stored)}, trace ${JSON.stringify(expected)}`)
    }
    const detail = detailDifference(raw, everyRecord())
    if (detail !== undefined) return fail(detail)
    const keys = await keyCount()
    if (keys !== state.keyStore) return fail(`${keys} device keys, trace ${state.keyStore}`)
    const meta = await readStoredMeta()
    const epoch = state.journalEpoch === 0 ? null : state.journalEpoch
    if (meta.epoch !== epoch || JSON.stringify(meta.unusable) !== '[]') {
      return fail(`epoch ${meta.epoch} and list ${JSON.stringify(meta.unusable)}, trace epoch ${epoch}`)
    }

    const counts = wroteStates ? afterWriter : real
    if (wroteStates) totals.comparisonsAfterWriter += 1
    else totals.comparisons += 1
    for (const b of [cycleBehaviour, pullBehaviour]) {
      if (b === undefined) continue
      cycleCounts[b].comparisons += 1
      const key = `cycle:${b}`
      if (!seen.has(key)) cycleCounts[b].traces += 1
      seen.add(key)
    }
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

describe('the sync cycle in the TLA+ trace set', () => {
  // Each behaviour of a real cycle must be seen in at least 20 traces, apart from the two accepted
  // for now as fewer (listed with their counts below).
  it.each((Object.keys(cycleBehaviours) as CycleBehaviour[]).filter((b) => !fewerThan20.includes(b)))(
    'sees "%s" in at least 20 traces',
    (behaviour) => {
      expect(cycleCounts[behaviour].traces).toBeGreaterThanOrEqual(20)
    },
  )
})

afterAll(() => {
  const rows = (Object.keys(behaviours) as Behaviour[]).map((b) => ({
    behaviour: b,
    'traces (real)': real[b].traces,
    'comparisons (real)': real[b].comparisons,
    'traces (after writer)': afterWriter[b].traces,
    'comparisons (after writer)': afterWriter[b].comparisons,
  }))
  const cycleRows = (Object.keys(cycleBehaviours) as CycleBehaviour[]).map((b) => ({
    behaviour: b,
    traces: cycleCounts[b].traces,
    comparisons: cycleCounts[b].comparisons,
    'fewer than 20 accepted': fewerThan20.includes(b),
  }))
  console.log(JSON.stringify({ totals, behaviours: rows, cycles: cycleRows }, null, 1))
})
