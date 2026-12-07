/// <reference types="node" />
// Real signed records for the journal's tests, from core/vectors/signed-records.json and
// records.json (shipped beside the core's .wasm). Nothing here asks the code under test or the
// core anything: a record's kind is what records.json states its source body reads as, its id is
// the SHA-256 of its body taken here with Node's own hash, and whether its signature is good is
// what signed-records.json says the plain-Python signer made.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { RecordKind, SignedRecord } from '../core/load-core.ts'

type Raw = {
  name: string
  source: string
  body: string
  signature: string
  made: string
  environment: number | string
}
type Source = { name: string; reading?: { kind: RecordKind } }

// A record and the facts about it the tests compare with.
export type TestRecord = {
  name: string
  record: SignedRecord
  // The id, lower-case hex.
  id: string
  // The environment it was made for and is checked in.
  environment: number
  // What its source body reads as, or undefined for a body that does not decode.
  kind: RecordKind | undefined
}

// Environments run up to 2^64 - 1; a number that is not a safe integer is kept as its source
// text, and such cases are left out below.
type Reviver = (key: string, value: unknown, context: { source?: string }) => unknown
const exact: Reviver = (_key, value, context) =>
  typeof value === 'number' && !Number.isSafeInteger(value) && context.source !== undefined
    ? context.source
    : value

function read<T>(file: string): T {
  return JSON.parse(
    readFileSync(`node_modules/fortymm-core-wasm/${file}`, 'utf8'),
    exact as Parameters<typeof JSON.parse>[1],
  ) as T
}

function bytes(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'hex'))
}

const kinds = new Map(
  read<{ cases: Source[] }>('records.json').cases.map((source) => [
    source.name,
    source.reading?.kind,
  ]),
)

const all: (TestRecord & { made: string; caseName: string })[] = read<{ cases: Raw[] }>(
  'signed-records.json',
)
  .cases.filter((raw) => typeof raw.environment === 'number')
  .map((raw) => ({
    name: raw.name,
    caseName: raw.name.slice(raw.source.length + 1),
    made: raw.made,
    record: { body: bytes(raw.body), signature: bytes(raw.signature) },
    id: createHash('sha256').update(Buffer.from(raw.body, 'hex')).digest('hex'),
    environment: raw.environment as number,
    kind: kinds.get(raw.source),
  }))

// Records with a good signature, checked in their own environment, whose body decodes: the
// records a journal takes. One per body.
export const goodRecords: TestRecord[] = all.filter(
  (r) => r.made === 'good' && r.caseName === 'good' && r.kind !== undefined,
)

// The good records of one kind.
export function goodOfKind(kind: RecordKind): TestRecord[] {
  return goodRecords.filter((r) => r.kind === kind)
}

// Records the core's check refuses, by why, as signed-records.json says each was made: a bad
// signature of each sort in the record's own environment, a good one in another environment, and
// bodies that do not decode.
export const refusedRecords: Record<string, TestRecord[]> = {
  'signed by another key': all.filter((r) => r.caseName === 'other-key'),
  'signed over another body': all.filter((r) => r.caseName === 'other-body'),
  'a high s': all.filter((r) => r.caseName === 'high-s'),
  'a signer off the curve': all.filter((r) => r.caseName === 'off-curve'),
  'another environment': all.filter((r) => r.caseName === 'wrong environment, one above'),
  'a body that does not decode': all.filter((r) => r.kind === undefined),
}

// The first `count` of `records`, spread over the whole list rather than its start.
export function spread<T>(records: T[], count: number): T[] {
  if (records.length <= count) return records
  return Array.from({ length: count }, (_, i) => records[Math.floor((i * records.length) / count)])
}
