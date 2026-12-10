/// <reference types="node" />
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadCore } from '../core/load-core.ts'
import { commit, type Draft } from './commit.ts'
import { readJournal } from './journal-reader.ts'
import { idOf } from './sync-cases.ts'
import { environment, json, serveBoth, stubEnvironment } from './sync-test-journal.ts'
import { syncCycle } from './sync.ts'
import { deviceSigner } from './test-signing.ts'

// Signing a match with the device key and saving it (commit.ts), then sending it (sync.ts), with
// real WebCrypto, real Web Locks and an in-memory IndexedDB. How a match's body is built is the
// core's, checked against its own case file (core/vectors/match-bodies.json, and
// src/core/match.test.ts for this binding); here the body must be exactly what the core builds from
// the draft, the device key, this build's environment, and the random value and clock the commit
// took, which these tests fix.

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const random = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])
const clock = 1_765_400_000_000

// The commit's random value and clock, fixed. Only an 8-byte request is the record's random value.
function fixRandomAndClock() {
  const getRandomValues = crypto.getRandomValues.bind(crypto)
  vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
    if (!(array instanceof Uint8Array && array.length === 8)) return getRandomValues(array)
    array.set(random)
    return array
  })
  vi.spyOn(Date, 'now').mockReturnValue(clock)
}

function player(fill: number): Uint8Array {
  return new Uint8Array(32).fill(fill)
}

type MatchDraft = Extract<Draft, { kind: 'match' }>

// Drafts a feature may make: with an opponent or none, a team on a side, and the signer's player
// on either side, since nothing makes the signer's side the first.
const drafts: [string, MatchDraft][] = [
  ['one against one, rated, best of 5', { kind: 'match', sides: [[player(1)], [player(2)]], bestOf: 5, rated: true }],
  ['one against nobody, best of 1', { kind: 'match', sides: [[player(1)], []], bestOf: 1, rated: false }],
  ['nobody against one, best of 3', { kind: 'match', sides: [[], [player(1)]], bestOf: 3, rated: false }],
  ['two against two, rated, best of 7', { kind: 'match', sides: [[player(1), player(3)], [player(2), player(4)]], bestOf: 7, rated: true }],
  ['one against one, unrated, best of 3', { kind: 'match', sides: [[player(9)], [player(1)]], bestOf: 3, rated: false }],
]

const refusedDrafts: [string, MatchDraft][] = [
  ['no players', { kind: 'match', sides: [[], []], bestOf: 5, rated: false }],
  ['rated against nobody', { kind: 'match', sides: [[player(1)], []], bestOf: 5, rated: true }],
  ['rated with nobody on the first side', { kind: 'match', sides: [[], [player(1)]], bestOf: 3, rated: true }],
  ['too many players', { kind: 'match', sides: [Array.from({ length: 130 }, (_, i) => player(i)), []], bestOf: 5, rated: false }],
]

function commitMatch(draft: MatchDraft) {
  stubEnvironment()
  fixRandomAndClock()
  return commit(draft)
}

async function onlyEntry() {
  const journal = await readJournal()
  if (journal.length !== 1) throw new Error(`the journal holds ${journal.length} entries`)
  return journal[0]!
}

describe('committing a match', () => {
  it.each(drafts)('reports it saved: %s', async (_name, draft) => {
    expect(await commitMatch(draft)).toMatchObject({ ok: true, outcome: 'saved' })
  })

  it.each(drafts)('stores exactly the body the core builds from the draft: %s', async (_name, draft) => {
    await commitMatch(draft)
    const core = await loadCore()
    const expected = core.match_body(await deviceSigner(), environment, random, clock, draft.sides, draft.bestOf, draft.rated)
    expect([...(await onlyEntry()).body]).toEqual([...expected])
  })

  it.each(drafts)('reports the record id of the body as the match id: %s', async (_name, draft) => {
    const result = await commitMatch(draft)
    expect(result.ok && result.id).toBe(idOf((await onlyEntry()).body))
  })

  it.each(drafts)('stores what the core reads as a match: %s', async (_name, draft) => {
    await commitMatch(draft)
    const entry = await onlyEntry()
    const core = await loadCore()
    expect(core.check_record(entry.body, entry.signature, environment, []).kindNumber).toBe(3n)
  })

  it.each(drafts)('stores what passes the core\'s check: %s', async (_name, draft) => {
    await commitMatch(draft)
    const entry = await onlyEntry()
    const core = await loadCore()
    expect(core.check_record(entry.body, entry.signature, environment, []).check.check).toBe('passed')
  })

  it.each(drafts)('stores it held: %s', async (_name, draft) => {
    await commitMatch(draft)
    expect((await onlyEntry()).state).toEqual({ state: 'held' })
  })
})

describe('a match the core will not build', () => {
  it.each(refusedDrafts)('is refused: %s', async (_name, draft) => {
    expect(await commitMatch(draft)).toEqual({ ok: false, reason: 'draft-refused' })
  })

  it.each(refusedDrafts)('leaves nothing in the journal: %s', async (_name, draft) => {
    await commitMatch(draft)
    expect(await readJournal()).toEqual([])
  })
})

// A stand-in for the server that holds every record it is sent, in epoch 1. Its pull is answered
// 503, so changes nothing.
async function serveHolds() {
  return serveBoth(await loadCore(), async (posted) =>
    json(200, {
      data: posted.ids.map((id) => ({ type: 'record', id, attributes: { answer: 'holds' } })),
      meta: { stamp: '0'.repeat(16), epoch: 1 },
    }),
  )
}

describe('a saved match and the next sync cycle', () => {
  it.each(drafts)('sends it: %s', async (_name, draft) => {
    const result = await commitMatch(draft)
    const { posts } = await serveHolds()
    await syncCycle()
    expect(posts.map((p) => p.ids)).toEqual([[result.ok && result.id]])
  })

  it.each(drafts)('marks it acknowledged as held by the server: %s', async (_name, draft) => {
    await commitMatch(draft)
    await serveHolds()
    await syncCycle()
    expect((await onlyEntry()).state).toEqual({ state: 'acknowledged', answer: { answer: 'holds' } })
  })

  it.each(drafts)('keeps it held while the server cannot be reached: %s', async (_name, draft) => {
    await commitMatch(draft)
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch')
    })
    await syncCycle()
    expect((await onlyEntry()).state).toEqual({ state: 'held' })
  })
})
