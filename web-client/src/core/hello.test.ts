/// <reference types="node" />
// Building the body of a hello record through the core's wasm package, against the hello cases in
// core/vectors/records.json (shipped beside the .wasm): the bodies the Rust generator wrote from
// plain CBOR values and the Rust and Python builds check too. The refused keys with no point come
// from core/vectors/off-curve-keys.json, shipped there as well.
import { readFileSync } from 'node:fs'
import { hello_body, initSync } from 'fortymm-core-wasm'
import { beforeAll, describe, expect } from 'vitest'
import { it } from '../setupTests.ts'

type Fields = Record<string, number | bigint | string>
type RecordCase = { name: string; body: string; expected: { content?: string; fields?: Fields } }
type HelloCase = {
  name: string
  body: string
  environment: number | bigint
  signer: string
  random: string
  clock: number | bigint | undefined
}

// The case file holds environments and clock readings up to 2^64 - 1, past what a JS number holds
// exactly, so a number that is not a safe integer is read from its source text as a bigint.
type Reviver = (key: string, value: unknown, context: { source?: string }) => unknown
const exact: Reviver = (_key, value, context) =>
  typeof value === 'number' && !Number.isSafeInteger(value) && context.source !== undefined
    ? BigInt(context.source)
    : value

function readCases<T>(file: string): T {
  return JSON.parse(
    readFileSync(`node_modules/fortymm-core-wasm/${file}`, 'utf8'),
    exact as Parameters<typeof JSON.parse>[1],
  ) as T
}

const cases: HelloCase[] = readCases<{ cases: RecordCase[] }>('records.json')
  .cases.filter((c) => c.expected.content === 'hello')
  .map((c) => {
    const fields = c.expected.fields ?? {}
    return {
      name: c.name,
      body: c.body,
      environment: fields['2'] as number | bigint,
      signer: String(fields['3']),
      random: String(fields['4']),
      clock: fields['5'] as number | bigint | undefined,
    }
  })

const offCurve = readCases<{ keys: { name: string; public_key: string; on_curve: boolean }[] }>(
  'off-curve-keys.json',
).keys.filter((key) => !key.on_curve)

function bytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
}

function hex(data: Uint8Array): string {
  return Array.from(data, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function withFirstByte(signer: string, first: number): Uint8Array {
  const key = bytes(signer)
  key[0] = first
  return key
}

// Each refusal is checked by its message, so a panic in the core (which also throws) does not pass.
const NOT_A_KEY = /not a P-256 public key/

const sample = cases.find((c) => typeof c.clock === 'number' && c.clock > 0) ?? cases[0]

beforeAll(() => {
  initSync({ module: readFileSync('node_modules/fortymm-core-wasm/fortymm_core_wasm_bg.wasm') })
})

describe('building a hello body', () => {
  it('has at least 20 hello cases to check', () => {
    expect(cases.length).toBeGreaterThanOrEqual(20)
  })

  it('has at least 20 keys with no point to check', () => {
    expect(offCurve.length).toBeGreaterThanOrEqual(20)
  })

  it.each(cases)('builds the bytes of $name from its fields', (c) => {
    expect(
      hex(hello_body(bytes(c.signer), c.environment, bytes(c.random), c.clock)),
    ).toBe(c.body)
  })

  it('reads a safe clock reading the same as a number or a bigint', () => {
    const clock = BigInt(sample.clock ?? 0)
    expect(
      hex(hello_body(bytes(sample.signer), sample.environment, bytes(sample.random), clock)),
    ).toBe(sample.body)
  })

  it('reads a safe environment the same as a number or a bigint', () => {
    const environment = BigInt(sample.environment)
    expect(
      hex(hello_body(bytes(sample.signer), environment, bytes(sample.random), sample.clock)),
    ).toBe(sample.body)
  })

  it('leaves the clock out when it is null', () => {
    const noClock = cases.find((c) => c.clock === undefined) ?? cases[0]
    expect(
      hex(hello_body(bytes(noClock.signer), noClock.environment, bytes(noClock.random), null)),
    ).toBe(noClock.body)
  })

  it.each(offCurve)('refuses the signer with no point: $name', (key) => {
    expect(() => hello_body(bytes(key.public_key), 1, new Uint8Array(8), undefined)).toThrow(
      NOT_A_KEY,
    )
  })

  it.each([0x00, 0x04, 0x05])('refuses a signer starting %i', (first) => {
    expect(() =>
      hello_body(withFirstByte(sample.signer, first), 1, bytes(sample.random), undefined),
    ).toThrow(NOT_A_KEY)
  })

  it.each([32, 34, 65])('refuses a signer of %i bytes', (length) => {
    expect(() =>
      hello_body(new Uint8Array(length).fill(2), 1, bytes(sample.random), undefined),
    ).toThrow(NOT_A_KEY)
  })

  it.each([7, 9])('refuses a random value of %i bytes', (length) => {
    expect(() =>
      hello_body(bytes(sample.signer), 1, new Uint8Array(length), undefined),
    ).toThrow(/a random value is 8 bytes/)
  })

  it.each([-1, 1.5, Number.NaN, 2 ** 53, '1', -1n, 2n ** 64n])(
    'refuses the environment %s',
    (environment) => {
      expect(() =>
        hello_body(bytes(sample.signer), environment, bytes(sample.random), undefined),
      ).toThrow(/an environment is a/)
    },
  )

  it.each([-1, 1.5, Number.NaN, -1n, 2n ** 64n, '0'])('refuses the clock reading %s', (clock) => {
    expect(() => hello_body(bytes(sample.signer), 1, bytes(sample.random), clock)).toThrow(
      /a clock reading is/,
    )
  })
})
