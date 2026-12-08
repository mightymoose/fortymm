import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Real signed records for the journal's browser tests: the good records of
// core/vectors/signed-records.json (shipped beside the core's .wasm) made for environment 3, the
// environment every build here is made for. Each id is the SHA-256 of the body, taken here.
export type HexRecord = { id: string; body: string; signature: string }

type Raw = { name: string; source: string; body: string; signature: string; made: string; environment: unknown }

export const recordsForThisBuild: HexRecord[] = (
  JSON.parse(
    readFileSync('node_modules/fortymm-core-wasm/signed-records.json', 'utf8'),
  ) as { cases: Raw[] }
).cases
  .filter((c) => c.made === 'good' && c.name === `${c.source} good` && c.environment === 3)
  .map((c) => ({
    id: createHash('sha256').update(Buffer.from(c.body, 'hex')).digest('hex'),
    body: c.body,
    signature: c.signature,
  }))

// The records of recordsForThisBuild whose body reads as a kind the api stores straight away and
// never holds back behind another record (kind "other", as core/vectors/records.json reads each
// source body), so the real api acknowledges every one of them whenever it is sent.
const readings = new Map(
  (
    JSON.parse(readFileSync('node_modules/fortymm-core-wasm/records.json', 'utf8')) as {
      cases: { name: string; reading?: { kind: string } }[]
    }
  ).cases.map((c) => [c.name, c.reading?.kind]),
)
export const acknowledgedRecords: HexRecord[] = (
  JSON.parse(
    readFileSync('node_modules/fortymm-core-wasm/signed-records.json', 'utf8'),
  ) as { cases: Raw[] }
).cases
  .filter(
    (c) =>
      c.made === 'good' &&
      c.name === `${c.source} good` &&
      c.environment === 3 &&
      readings.get(c.source) === 'other',
  )
  .map((c) => ({
    id: createHash('sha256').update(Buffer.from(c.body, 'hex')).digest('hex'),
    body: c.body,
    signature: c.signature,
  }))

// A reproducible stream of numbers from 0 to 1 for `seed`.
export function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// `count` records drawn from the first `pool` of recordsForThisBuild, repeats allowed.
export function draw(random: () => number, count: number, pool: number): HexRecord[] {
  return Array.from({ length: count }, () => recordsForThisBuild[Math.floor(random() * pool)])
}
