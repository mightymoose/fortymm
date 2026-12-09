/// <reference types="node" />
// The journal's sync decisions through the core's wasm package, checked against the cases the Rust
// build replays (core/vectors/journal.json, shipped beside the .wasm), so the web client gets the
// same answers with nothing lost in translation.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { beforeAll, describe, expect } from 'vitest'
import { it } from '../setupTests.ts'
import {
  type Answer,
  type AppliedReply,
  type Batch,
  type Core,
  type JournalEntry,
  loadCore,
  type RecordKind,
  type RecordState,
  type ReplyAnswer,
  type ReplyItem,
  type SeenEpoch,
} from './load-core.ts'

type CaseEntry = [number, RecordKind, string]
type NextBatchCase = {
  journal: CaseEntry[]
  epoch: number | null
  limit: number
  expected: { ids: number[]; epoch: number | null }
}
type ApplyReplyCase = {
  journal: CaseEntry[]
  epoch: number | null
  reply_epoch: number
  reply: [number, string][]
  expected: { journal: CaseEntry[]; epoch: number; unusable: number[] }
}
type SeeEpochCase = {
  journal: CaseEntry[]
  epoch: number | null
  seen: number
  expected: { journal: CaseEntry[]; epoch: number }
}
type Cases = {
  next_batch: NextBatchCase[]
  apply_reply: ApplyReplyCase[]
  see_epoch: SeeEpochCase[]
}

const cases = JSON.parse(
  readFileSync('node_modules/fortymm-core-wasm/journal.json', 'utf8'),
) as Cases

// The case file numbers its records; the Rust replay puts the number in the id's first 8 bytes,
// little-endian.
function id(n: number): Uint8Array {
  const bytes = new Uint8Array(32)
  new DataView(bytes.buffer).setBigUint64(0, BigInt(n), true)
  return bytes
}

function answer(name: string): Answer {
  const refused = /^refused\((\d+)\)$/.exec(name)
  if (refused) return { answer: 'refused', reason: Number(refused[1]) }
  if (name === 'holds' || name === 'applied') return { answer: name }
  throw new Error(`not an answer: ${name}`)
}

function state(name: string): RecordState {
  if (name === 'held') return { state: 'held' }
  if (name === 'no_answer') return { state: 'no-answer' }
  return { state: 'acknowledged', answer: answer(name) }
}

function replyAnswer(name: string): ReplyAnswer {
  return name === 'retry_later' ? { answer: 'retry-later' } : answer(name)
}

function journal(entries: CaseEntry[]): JournalEntry[] {
  return entries.map(([n, kind, name]) => ({ id: id(n), kind, state: state(name) }))
}

function reply(items: [number, string][]): ReplyItem[] {
  return items.map(([n, name]) => ({ id: id(n), answer: replyAnswer(name) }))
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// A differing case as the failure shows it: ids in hex rather than 32 lines of bytes each.
function readable(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) => (v instanceof Uint8Array ? hex(v) : v)),
  )
}

const heldScore: JournalEntry[] = [{ id: id(1), kind: 'score', state: { state: 'held' } }]

let core: Core

// The mock (setupTests.ts) loads the real .wasm from disk, so this checks the Core types too.
beforeAll(async () => {
  core = await loadCore()
})

describe("the core's journal", () => {
  it('sends the batch every next_batch case expects', () => {
    const differing = cases.next_batch.flatMap((c, index) => {
      const got = core.next_batch(journal(c.journal), c.epoch, c.limit)
      const want: Batch = { ids: c.expected.ids.map(id), epoch: c.expected.epoch }
      return isDeepStrictEqual(got, want) ? [] : [readable({ index, case: c, got, want })]
    })
    expect(differing).toEqual([])
  })

  it('applies a reply as every apply_reply case expects', () => {
    const differing = cases.apply_reply.flatMap((c, index) => {
      const got = core.apply_reply(journal(c.journal), c.epoch, c.reply_epoch, reply(c.reply))
      const want: AppliedReply = {
        entries: journal(c.expected.journal),
        epoch: c.expected.epoch,
        unusable: c.expected.unusable.map(id),
      }
      return isDeepStrictEqual(got, want) ? [] : [readable({ index, case: c, got, want })]
    })
    expect(differing).toEqual([])
  })

  it('sees an epoch as every see_epoch case expects', () => {
    const differing = cases.see_epoch.flatMap((c, index) => {
      const got = core.see_epoch(journal(c.journal), c.epoch, c.seen)
      const want: SeenEpoch = { entries: journal(c.expected.journal), epoch: c.expected.epoch }
      return isDeepStrictEqual(got, want) ? [] : [readable({ index, case: c, got, want })]
    })
    expect(differing).toEqual([])
  })

  it('refuses an epoch seen of 0, since the server starts at 1', () => {
    expect(() => core.see_epoch(heldScore, null, 0)).toThrow(
      'the epoch seen is a whole number from 1',
    )
  })

  it('refuses no epoch seen', () => {
    const noEpoch = null as unknown as number
    expect(() => core.see_epoch(heldScore, null, noEpoch)).toThrow(
      'the epoch seen is a whole number from 1',
    )
  })

  it('refuses an epoch seen past 2^53 - 1, which a number cannot hold exactly', () => {
    expect(() => core.see_epoch(heldScore, null, 2 ** 53)).toThrow(
      'the epoch seen is a whole number from 1 to 2^53 - 1',
    )
  })

  it("refuses a journal epoch of 0 when seeing one, since the server's start at 1", () => {
    expect(() => core.see_epoch(heldScore, 0, 1)).toThrow(
      "the journal's epoch (or null) is a whole number from 1",
    )
  })

  it('refuses a reply epoch of 0, since the server starts at 1', () => {
    expect(() => core.apply_reply(heldScore, null, 0, [])).toThrow(
      "a reply's epoch is a whole number from 1",
    )
  })

  it('refuses a reply with no epoch', () => {
    const noEpoch = null as unknown as number
    expect(() => core.apply_reply(heldScore, null, noEpoch, [])).toThrow(
      "a reply's epoch is a whole number from 1",
    )
  })

  it('refuses a record id that is not 32 bytes', () => {
    const entries = [{ ...heldScore[0], id: new Uint8Array(31) }]
    expect(() => core.next_batch(entries, null, 1)).toThrow('a record id is 32 bytes, not 31')
  })

  it('refuses a journal epoch of 0, since the server starts at 1', () => {
    expect(() => core.next_batch(heldScore, 0, 1)).toThrow(
      "the journal's epoch (or null) is a whole number from 1",
    )
  })

  it('refuses a negative limit', () => {
    expect(() => core.next_batch(heldScore, null, -1)).toThrow(
      'the limit is a whole number from 0',
    )
  })

  it('refuses a fractional limit', () => {
    expect(() => core.next_batch(heldScore, null, 1.5)).toThrow(
      'the limit is a whole number from 0',
    )
  })

  it('refuses a kind that is not one of the six', () => {
    const entries = [{ ...heldScore[0], kind: 'match' as RecordKind }]
    expect(() => core.next_batch(entries, null, 1)).toThrow('unknown variant `match`')
  })

  it('refuses a state that is not one of the three', () => {
    const entries = [{ ...heldScore[0], state: { state: 'sent' } as unknown as RecordState }]
    expect(() => core.next_batch(entries, null, 1)).toThrow('unknown variant `sent`')
  })
})
