/// <reference types="node" />
// Cases for the sync cycle's unit tests (sync.test.ts, sync-pull.test.ts), built from the core's
// own case file, core/vectors/journal.json (shipped beside the .wasm), which
// requirements/oracle/vectors.py writes from the compiled SyncDecisions Dafny spec (NextBatch,
// ApplyEpochReply and SeeEpoch). Each case's numbered records become real signed records of the
// case's kind (test-records.ts), so the cycle packs real bytes. Nothing here asks the code under
// test anything: what a cycle must leave behind is the case's own expected journal, epoch and list,
// and what it must send is the design's send order (J7) worked out here.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { RecordKind, RecordState } from '../core/load-core.ts'
import { goodOfKind, type TestRecord } from './test-records.ts'

type CaseEntry = [number, RecordKind, string]
export type ApplyReplyCase = {
  journal: CaseEntry[]
  epoch: number | null
  reply_epoch: number
  reply: [number, string][]
  expected: { journal: CaseEntry[]; epoch: number; unusable: number[] }
}
type NextBatchCase = { journal: CaseEntry[]; epoch: number | null; limit: number }
export type SeeEpochCase = {
  journal: CaseEntry[]
  epoch: number | null
  seen: number
  expected: { journal: CaseEntry[]; epoch: number }
}
type Cases = { next_batch: NextBatchCase[]; apply_reply: ApplyReplyCase[]; see_epoch: SeeEpochCase[] }

export const cases = JSON.parse(
  readFileSync('node_modules/fortymm-core-wasm/journal.json', 'utf8'),
) as Cases

// A stored state as the journal keeps it, from a case's state name.
export function stateOf(name: string): RecordState {
  if (name === 'held') return { state: 'held' }
  if (name === 'no_answer') return { state: 'no-answer' }
  const refused = /^refused\((\d+)\)$/.exec(name)
  if (refused) return { state: 'acknowledged', answer: { answer: 'refused', reason: Number(refused[1]) } }
  if (name === 'holds' || name === 'applied') return { state: 'acknowledged', answer: { answer: name } }
  throw new Error(`not a state: ${name}`)
}

// The api's attributes for a case's reply answer.
export function attributesOf(name: string): { answer: string; reason?: number } {
  const refused = /^refused\((\d+)\)$/.exec(name)
  if (refused) return { answer: 'refused', reason: Number(refused[1]) }
  return { answer: name }
}

// A seeded generator of numbers in [0, 1) (mulberry32), so every run builds the same cases.
export function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffled<T>(items: T[], random: () => number): T[] {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

// Each kind's real records, as test-records.ts gives them.
const pools = new Map<RecordKind, TestRecord[]>()
function pool(kind: RecordKind): TestRecord[] {
  if (!pools.has(kind)) pools.set(kind, goodOfKind(kind))
  return pools.get(kind)!
}

// A case's records as real ones: each case number gets the next unused record of its kind, from a
// place in the pool that depends on `seed`. Undefined if a kind has too few.
export function realRecords(entries: CaseEntry[], seed: number): Map<number, TestRecord> | undefined {
  const chosen = new Map<number, TestRecord>()
  const used = new Map<RecordKind, number>()
  for (const [n, kind] of entries) {
    const records = pool(kind)
    const next = used.get(kind) ?? 0
    if (next >= records.length) return undefined
    chosen.set(n, records[(seed * 7 + next) % records.length])
    used.set(kind, next + 1)
  }
  return chosen
}

// The order the design sends held records in (J7): everything but temporary scores in journal
// order, then temporary scores.
export function sendOrder(entries: CaseEntry[]): number[] {
  const held = entries.filter(([, , state]) => state === 'held')
  return [
    ...held.filter(([, kind]) => kind !== 'score').map(([n]) => n),
    ...held.filter(([, kind]) => kind === 'score').map(([n]) => n),
  ]
}

// The apply_reply cases a single cycle can meet: the reply names, each once, exactly the records a
// cycle of some limit sends from the case's journal. `limit` is that limit.
export type CycleCase = ApplyReplyCase & { index: number; limit: number }
export const cycleCases: CycleCase[] = cases.apply_reply.flatMap((c, index) => {
  const order = sendOrder(c.journal)
  const named = c.reply.map(([n]) => n)
  const limit = named.length
  const prefix = new Set(order.slice(0, limit))
  if (limit === 0 || new Set(named).size !== limit || !named.every((n) => prefix.has(n))) return []
  return [{ ...c, index, limit }]
})

export type Era = 'none' | 'same' | 'higher' | 'lower'
// How a case's reply epoch stands to the journal's: the journal has heard none, or the reply is
// from the same, a higher or a lower epoch.
export function era(c: ApplyReplyCase): Era {
  if (c.epoch === null) return 'none'
  if (c.reply_epoch === c.epoch) return 'same'
  return c.reply_epoch > c.epoch ? 'higher' : 'lower'
}

// Journals with something held, from every case of the file, for cycles whose reply is not used.
export const heldJournals: { journal: CaseEntry[]; epoch: number | null }[] = [
  ...cases.next_batch,
  ...cases.apply_reply,
].filter((c) => c.journal.some(([, , state]) => state === 'held'))

// Journals with nothing held (an empty journal included).
export const settledJournals: { journal: CaseEntry[]; epoch: number | null }[] = [
  ...cases.next_batch,
  ...cases.apply_reply,
].filter((c) => !c.journal.some(([, , state]) => state === 'held'))

// The id of a body, lower-case hex, with Node's own SHA-256.
export function idOf(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex')
}
