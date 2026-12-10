/// <reference types="node" />
// Building the body of a match record through the core's wasm package, against
// core/vectors/match-bodies.json (shipped beside the .wasm): bodies written by the Rust generator
// with a CBOR writer apart from the core, and the reason each refused case is refused.
import { readFileSync } from 'node:fs'
import { initSync, match_body } from 'fortymm-core-wasm'
import { beforeAll, describe, expect } from 'vitest'
import { it } from '../setupTests.ts'

type Inputs = {
  environment: number | bigint
  signer: string
  random: string
  clock?: number | bigint
  sides: [string[], string[]]
  best_of: number
  rated: boolean
}
type MatchCase = { name: string; inputs: Inputs; body?: string; refused?: string }

// The case file holds environments and clock readings up to 2^64 - 1, past what a JS number holds
// exactly, so a number that is not a safe integer is read from its source text as a bigint.
type Reviver = (key: string, value: unknown, context: { source?: string }) => unknown
const exact: Reviver = (_key, value, context) =>
  typeof value === 'number' && !Number.isSafeInteger(value) && context.source !== undefined
    ? BigInt(context.source)
    : value

const cases: MatchCase[] = (
  JSON.parse(
    readFileSync('node_modules/fortymm-core-wasm/match-bodies.json', 'utf8'),
    exact as Parameters<typeof JSON.parse>[1],
  ) as { cases: MatchCase[] }
).cases

const good = cases.filter((c) => c.body !== undefined)
const refused = cases.filter((c) => c.refused !== undefined)

// Each refusal is checked by its message, so a panic in the core (which also throws) does not pass.
const MESSAGES: Record<string, RegExp> = {
  signer: /not a P-256 public key/,
  'no-players': /a match needs a player on at least one side/,
  'rated-with-an-empty-side': /a rated match needs a player on both sides/,
  'too-large': /longer than 4096 bytes/,
}

function bytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
}

function hex(data: Uint8Array): string {
  return Array.from(data, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function build(inputs: Inputs, change: Partial<Record<keyof Inputs, unknown>> = {}): Uint8Array {
  const given = { ...inputs, ...change }
  const sides = change.sides ?? inputs.sides.map((side) => side.map(bytes))
  return match_body(
    bytes(given.signer as string),
    given.environment,
    bytes(given.random as string),
    given.clock,
    sides,
    given.best_of,
    given.rated,
  )
}

const sample = good.find((c) => c.inputs.sides.every((side) => side.length > 0)) ?? good[0]

beforeAll(() => {
  initSync({ module: readFileSync('node_modules/fortymm-core-wasm/fortymm_core_wasm_bg.wasm') })
})

describe('building a match body', () => {
  it('has at least 20 match cases that build', () => {
    expect(good.length).toBeGreaterThanOrEqual(20)
  })

  it.each(Object.keys(MESSAGES))('has at least 20 cases refused for %s', (reason) => {
    expect(refused.filter((c) => c.refused === reason).length).toBeGreaterThanOrEqual(20)
  })

  it.each(good)('builds the bytes of $name from its inputs', (c) => {
    expect(hex(build(c.inputs))).toBe(c.body)
  })

  it.each(refused)('refuses $name for the reason it states', (c) => {
    expect(() => build(c.inputs)).toThrow(MESSAGES[c.refused ?? ''])
  })

  it('leaves the clock out when it is null', () => {
    const noClock = good.find((c) => c.inputs.clock === undefined) ?? good[0]
    expect(hex(build(noClock.inputs, { clock: null }))).toBe(noClock.body)
  })

  it.each([
    ['one side', [[]]],
    ['three sides', [[], [], []]],
    ['a side that is not an array', [new Uint8Array(32), []]],
    ['not an array', 'sides'],
  ])('refuses sides that are %s', (_what, sides) => {
    expect(() => build(sample.inputs, { sides })).toThrow(/the sides are two arrays of player ids/)
  })

  it.each([31, 33, 0])('refuses a player id of %i bytes', (length) => {
    expect(() =>
      build(sample.inputs, { sides: [[new Uint8Array(length)], [new Uint8Array(32)]] }),
    ).toThrow(/a player id is 32 bytes/)
  })

  it.each([0, 2, 4, 9, 11])('refuses best of %i', (bestOf) => {
    expect(() => build(sample.inputs, { best_of: bestOf })).toThrow(/best of is 1, 3, 5 or 7/)
  })

  it.each([-1, 2.5, '5', 5n])('refuses best of given as %s', (bestOf) => {
    expect(() => build(sample.inputs, { best_of: bestOf })).toThrow(/best of is/)
  })

  it.each([1, 0, 'true', null, undefined])('refuses rated given as %s', (rated) => {
    expect(() => build(sample.inputs, { rated })).toThrow(/rated is true or false/)
  })

  it.each([7, 9])('refuses a random value of %i bytes', (length) => {
    expect(() =>
      match_body(
        bytes(sample.inputs.signer),
        1,
        new Uint8Array(length),
        undefined,
        sample.inputs.sides.map((side) => side.map(bytes)),
        sample.inputs.best_of,
        sample.inputs.rated,
      ),
    ).toThrow(/a random value is 8 bytes/)
  })
})
