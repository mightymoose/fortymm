/// <reference types="node" />
// Checking one record through the core's wasm package, as a device does for each record it takes
// in (design section 5.3), against core/vectors/signed-records.json and records.json (shipped
// beside the .wasm). No expected answer comes from the core: signed-records.json states how each
// case was made, by a plain-Python signer, and records.json how each source body decodes or why it
// does not. This file combines those facts a third time, in plain TypeScript, as
// core/tests/record_check.rs and api/tests/test_core_record_check.py do.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { check_record, initSync } from 'fortymm-core-wasm'
import { beforeAll, describe, expect } from 'vitest'
import { it } from '../setupTests.ts'

type Party = { key: string } | { player: string }
type Source = {
  name: string
  expected: {
    fields?: Record<string, number | bigint | string>
    unreadable?: string
  }
  reading?: { kind: string; affects: Party | null }
}
type Raw = {
  name: string
  source: string
  body: string
  signer: string | null
  signature: string
  made: string
  environment: number | bigint
  // The byte written over the signer's first, if one was: no compressed key starts with it.
  signer_first_byte?: number
}
type Signer = { key: Uint8Array; account: Uint8Array }
type CheckJs =
  | { check: 'passed'; kind: string; signer: Signer; names: Uint8Array[] }
  | { check: 'failed-decode'; signer: Signer | null }
  | { check: 'failed-signature'; signer: Signer }
type RecordCheck = {
  id: Uint8Array
  check: CheckJs
  failure: string | null
  unresolved: Uint8Array[]
  kindNumber: bigint | null
}

// Environments run up to 2^64 - 1, past what a JS number holds exactly.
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

const sources = new Map(
  readCases<{ cases: Source[] }>('records.json').cases.map((c) => [c.name, c]),
)
const cases = readCases<{ cases: Raw[] }>('signed-records.json').cases

function bytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
}

function hex(data: Uint8Array): string {
  return Array.from(data, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function sha256(...parts: (Uint8Array | string)[]): string {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest('hex')
}

const accountOf = (key: string) => sha256('fortymm.account.v1\0', bytes(key))
const mappedAccount = (player: string) => sha256('an account in the test map', bytes(player))

function reasonKey(reason: string): number | null {
  const match = /^(MissingField|UnexpectedField|BadField)\((\d+)\)$/.exec(reason)
  return match ? Number(match[2]) : null
}

const signerRead = (reason: string) => (reasonKey(reason) ?? -1) > 3

// Key 2 (the environment) and key 3 (the signer) of a body whose keys 0 to 3 decode: a map head,
// three unsigned keys and values, then key 3, a 33-byte string.
function headerAtKey3(body: Uint8Array): [bigint, string] {
  let at = 1
  const uint = () => {
    const info = body[at] & 0x1f
    const size = info < 24 ? 0 : ({ 24: 1, 25: 2, 26: 4, 27: 8 }[info] ?? 0)
    const value = size === 0 ? BigInt(info) : BigInt(`0x${hex(body.slice(at + 1, at + 1 + size))}`)
    at += 1 + size
    return value
  }
  let environment = 0n
  for (let entry = 0; entry < 3; entry += 1) {
    uint()
    environment = uint()
  }
  uint()
  return [environment, hex(body.slice(at + 2, at + 35))]
}

const CBOR_TEXT: Record<string, string> = {
  Truncated: 'the input ends inside a value',
  TrailingBytes: 'bytes follow the value',
  NotShortest: 'an integer or length not in its shortest form',
}

// How the core words a decoding reason, written out from records.json's name for it.
function reasonText(reason: string): string {
  const key = reasonKey(reason)
  if (key !== null) {
    if (reason.startsWith('MissingField')) return `field ${key} is missing`
    if (reason.startsWith('UnexpectedField')) return `field ${key} is not allowed here`
    return `field ${key} is malformed`
  }
  if (reason.startsWith('Cbor(')) return `not canonical CBOR: ${CBOR_TEXT[reason.slice(5, -1)]}`
  return reason === 'TooLarge' ? 'the body is longer than 4096 bytes' : 'not a record'
}

type View = {
  check: string
  kind?: string
  signer: string | null
  names?: string[]
}

function expected(
  raw: Raw,
  mapped: boolean,
): { view: View; failure: string | null; unresolved: string[] } {
  const source = sources.get(raw.source)
  if (source === undefined) throw new Error(`no source ${raw.source}`)
  const body = bytes(raw.body)
  if (raw.signer_first_byte !== undefined) {
    return {
      view: { check: 'failed-decode', signer: null },
      failure: 'does not decode: field 3 is malformed',
      unresolved: [],
    }
  }
  if (source.reading === undefined) {
    const reason = source.expected.unreadable ?? ''
    if (!signerRead(reason)) {
      return {
        view: { check: 'failed-decode', signer: null },
        failure: `does not decode: ${reasonText(reason)}`,
        unresolved: [],
      }
    }
    // The environment is checked as soon as the signer is read.
    const [environment, key] = headerAtKey3(body)
    return {
      view: { check: 'failed-decode', signer: `${key}/${accountOf(key)}` },
      failure:
        environment === BigInt(raw.environment)
          ? `does not decode: ${reasonText(reason)}`
          : `made for environment ${environment}`,
      unresolved: [],
    }
  }
  const key = raw.signer ?? ''
  const signer = `${key}/${accountOf(key)}`
  const own = source.expected.fields?.['2']
  if (BigInt(raw.environment) !== BigInt(own ?? -1)) {
    return {
      view: { check: 'failed-decode', signer },
      failure: `made for environment ${String(own)}`,
      unresolved: [],
    }
  }
  if (raw.made !== 'good') {
    return {
      view: { check: 'failed-signature', signer },
      failure: 'its signature does not verify',
      unresolved: [],
    }
  }
  const party = source.reading.affects
  let names: string[] = []
  let unresolved: string[] = []
  if (party !== null && 'key' in party) names = [accountOf(party.key)]
  if (party !== null && 'player' in party) {
    if (mapped) names = [mappedAccount(party.player)]
    else unresolved = [party.player]
  }
  return {
    view: { check: 'passed', kind: source.reading.kind, signer, names },
    failure: null,
    unresolved,
  }
}

// Field 1 as records.json states it, for a body that decodes; null for one that does not.
function expectedKindNumber(raw: Raw): bigint | null {
  const source = sources.get(raw.source)
  const number = source?.expected.fields?.['1']
  if (raw.signer_first_byte !== undefined || source?.reading === undefined) return null
  return number === undefined ? null : BigInt(number)
}

function view(check: CheckJs): View {
  const signer = check.signer && `${hex(check.signer.key)}/${hex(check.signer.account)}`
  return check.check === 'passed'
    ? {
        check: check.check,
        kind: check.kind,
        signer,
        names: check.names.map(hex).sort(),
      }
    : { check: check.check, signer }
}

// Each named player once: the binding refuses a player given twice.
const fullMap: [Uint8Array, Uint8Array][] = [
  ...new Set(
    [...sources.values()].flatMap((s) => {
      const party = s.reading?.affects
      return party && 'player' in party ? [party.player] : []
    }),
  ),
].map((player) => [bytes(player), bytes(mappedAccount(player))])

function run(raw: Raw, players: [Uint8Array, Uint8Array][]): RecordCheck {
  return check_record(
    bytes(raw.body),
    bytes(raw.signature),
    raw.environment,
    players,
  ) as RecordCheck
}

function differing(holds: (raw: Raw) => boolean): string[] {
  return cases.filter((raw) => !holds(raw)).map((raw) => raw.name)
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

beforeAll(() => {
  initSync({
    module: readFileSync('node_modules/fortymm-core-wasm/fortymm_core_wasm_bg.wasm'),
  })
})

describe('checking one record', () => {
  it('has one case per records.json case, six more per decoding one, and a bad first byte per ten', () => {
    const decoding = [...sources.values()].filter((s) => s.reading !== undefined).length
    expect(cases.length).toBe(sources.size + 6 * decoding + Math.ceil(decoding / 10))
  })

  it('has at least 20 cases in every group', () => {
    const counts = new Map<string, number>()
    for (const raw of cases) {
      const wanted = expected(raw, true)
      const group = `${wanted.view.check} ${wanted.failure?.split(':')[0] ?? ''}`
      counts.set(group, (counts.get(group) ?? 0) + 1)
    }
    expect([...counts].filter(([, count]) => count < 20)).toEqual([])
  })

  it('gives every case the id of its bytes', () => {
    expect(differing((raw) => hex(run(raw, fullMap).id) === sha256(bytes(raw.body)))).toEqual([])
  })

  it('gives every case the check its facts give', () => {
    expect(
      differing((raw) => same(view(run(raw, fullMap).check), expected(raw, true).view)),
    ).toEqual([])
  })

  it('gives every case the kind number its source states, when it decodes', () => {
    expect(differing((raw) => run(raw, fullMap).kindNumber === expectedKindNumber(raw))).toEqual([])
  })

  it('gives every case the failure its facts give', () => {
    expect(
      differing((raw) => {
        return run(raw, fullMap).failure === expected(raw, true).failure
      }),
    ).toEqual([])
  })

  it('with no players known reports every named player and leaves its account out', () => {
    expect(
      differing((raw) => {
        const result = run(raw, [])
        const wanted = expected(raw, false)
        return same(
          [view(result.check), result.unresolved.map(hex)],
          [wanted.view, wanted.unresolved],
        )
      }),
    ).toEqual([])
  })

  it.each([0, 63, 65])('refuses a signature of %i bytes', (length) => {
    expect(() => check_record(bytes(cases[0].body), new Uint8Array(length), 1, [])).toThrow(
      /a signature is 64 bytes/,
    )
  })

  it.each([31, 33])('refuses a player of %i bytes', (length) => {
    expect(() =>
      check_record(bytes(cases[0].body), new Uint8Array(64), 1, [
        [new Uint8Array(length), new Uint8Array(32)],
      ]),
    ).toThrow(/a player id is 32 bytes/)
  })

  it('refuses a player given twice', () => {
    const player = new Uint8Array(32)
    expect(() =>
      check_record(bytes(cases[0].body), new Uint8Array(64), 1, [
        [player, new Uint8Array(32)],
        [player, new Uint8Array(32).fill(1)],
      ]),
    ).toThrow(/a player appears more than once/)
  })

  it.each([-1, 1.5, 2 ** 53, -1n, 2n ** 64n])('refuses the environment %s', (environment) => {
    expect(() => check_record(bytes(cases[0].body), new Uint8Array(64), environment, [])).toThrow(
      /an environment/,
    )
  })
})
