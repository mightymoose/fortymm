/// <reference types="node" />
// The core's parcel byte form through its wasm package (core/bindings/wasm), on the same cases the
// Rust and Python builds check: core/vectors/parcels.json, which core/vectors/parcels.py writes
// with a plain implementation of its own, and the earlier core's parcels in
// core/vectors/earlier-core.json, both shipped beside the .wasm. core/FORMAT.md section 6 gives the
// format.
import { readFileSync } from 'node:fs'
import { initSync, pack, unpack } from 'fortymm-core-wasm'
import { beforeAll, describe, expect } from 'vitest'
import { it } from '../setupTests.ts'

type RecordHex = { body: string; signature: string }
type Case = {
  name: string
  group: string
  environment: number
  records: RecordHex[]
  parcel: string | null
}
type Parcels = {
  groups: Record<string, number>
  cases: Case[]
  damaged: { name: string; bytes: string }[]
}
type Earlier = {
  parcels: { name: string; environment: number; records: string[]; binary: string }[]
}
type Unpacked = { environment: bigint; records: { body: Uint8Array; signature: Uint8Array }[] }

// JSON.parse loses environments above 2^53, so they are read back from their digits.
const parcels = JSON.parse(
  readFileSync('node_modules/fortymm-core-wasm/parcels.json', 'utf8'),
  (key, value, context?: { source: string }) =>
    key === 'environment' && context ? BigInt(context.source) : value,
) as Omit<Parcels, 'cases'> & { cases: (Omit<Case, 'environment'> & { environment: bigint })[] }
const earlier = JSON.parse(
  readFileSync('node_modules/fortymm-core-wasm/earlier-core.json', 'utf8'),
) as Earlier

// What parcels.json held when these tests were written: a guard against cases going missing.
const CASE_COUNT = 491
const DAMAGED_COUNT = 296
const EARLIER_PARCEL_COUNT = 5

function bytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
}

function hex(data: Uint8Array): string {
  return Array.from(data, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function records(given: RecordHex[]) {
  return given.map((r) => ({ body: bytes(r.body), signature: bytes(r.signature) }))
}

/// A parcel as hex, so two can be compared as plain values.
function shown(parcel: Unpacked) {
  return {
    environment: parcel.environment,
    records: parcel.records.map((r) => ({ body: hex(r.body), signature: hex(r.signature) })),
  }
}

/// The earlier core's standalone record, the CBOR array [body, signature], read by hand.
function standalone(recordHex: string): RecordHex {
  const data = bytes(recordHex)
  let at = 1
  const next = () => {
    const info = data[at] & 31
    const size = info === 24 ? 1 : info === 25 ? 2 : 0
    const length = size === 0 ? info : size === 1 ? data[at + 1] : (data[at + 1] << 8) | data[at + 2]
    at += 1 + size + length
    return hex(data.slice(at - length, at))
  }
  const body = next()
  return { body, signature: next() }
}

const good = parcels.cases.filter((c) => c.parcel !== null)
const refused = parcels.cases.filter((c) => c.parcel === null)

beforeAll(() => {
  initSync({ module: readFileSync('node_modules/fortymm-core-wasm/fortymm_core_wasm_bg.wasm') })
})

describe('the parcel byte form', () => {
  it('reads every case', () => {
    expect(parcels.cases).toHaveLength(CASE_COUNT)
  })

  it('reads every damaged byte string', () => {
    expect(parcels.damaged).toHaveLength(DAMAGED_COUNT)
  })

  it('reads every earlier parcel', () => {
    expect(earlier.parcels).toHaveLength(EARLIER_PARCEL_COUNT)
  })

  it('has at least twenty cases in every group', () => {
    expect(Object.entries(parcels.groups).filter(([, n]) => n < 20)).toEqual([])
  })

  it.each(good)('packs $name to its bytes', (c) => {
    expect(hex(pack(c.environment, records(c.records)))).toBe(c.parcel)
  })

  it.each(good)('unpacks $name to its environment and records in order', (c) => {
    expect(shown(unpack(bytes(c.parcel ?? '')) as Unpacked)).toEqual({
      environment: c.environment,
      records: c.records,
    })
  })

  it.each(good)('round-trips $name', (c) => {
    expect(shown(unpack(pack(c.environment, records(c.records))) as Unpacked)).toEqual({
      environment: c.environment,
      records: c.records,
    })
  })

  it.each(refused)('refuses to pack $name for one of its bodies', (c) => {
    expect(() => pack(c.environment, records(c.records))).toThrow(/^record \d+'s body /)
  })

  it.each(parcels.damaged)('finds $name damaged', (d) => {
    expect(() => unpack(bytes(d.bytes))).toThrow('damaged parcel')
  })

  it.each(earlier.parcels)("unpacks the earlier core's $name to its records", (p) => {
    expect(shown(unpack(bytes(p.binary)) as Unpacked)).toEqual({
      environment: BigInt(p.environment),
      records: p.records.map(standalone),
    })
  })

  it.each(earlier.parcels)("packs the earlier core's $name records to its bytes", (p) => {
    expect(hex(pack(BigInt(p.environment), records(p.records.map(standalone))))).toBe(p.binary)
  })

  it.each([-1n, 2n ** 64n])('refuses the environment %s', (environment) => {
    expect(() => pack(environment, [])).toThrow('an environment is a bigint')
  })

  it('refuses an environment that is a number, not a bigint', () => {
    expect(() => pack(2, [])).toThrow('an environment is a bigint')
  })

  it.each([0, 63, 65])('refuses a signature of %i bytes', (length) => {
    expect(() =>
      pack(2n, [{ body: bytes(good[30].records[0].body), signature: new Uint8Array(length) }]),
    ).toThrow('64 bytes')
  })
})
