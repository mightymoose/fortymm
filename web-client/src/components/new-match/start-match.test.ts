import { describe, expect } from 'vitest'
import { it } from '../../setupTests.ts'
import { matchDraft, type MatchChoice } from './start-match.ts'

// The draft Start match signs. Saving it is the journal's (src/journal/commit-match.test.ts), and
// the whole of Start match, offline then online, is journeys/tests/new-match.journey.ts.

const me = new Uint8Array(32).fill(1)
const opponent = '02'.repeat(32)

const choices: [string, MatchChoice][] = [
  ['against an opponent, rated, best of 5', { opponent, bestOf: 5, rated: true }],
  ['against an opponent, unrated, best of 3', { opponent, bestOf: 3, rated: false }],
  ['against no one, best of 1', { opponent: null, bestOf: 1, rated: false }],
  ['against no one, best of 7', { opponent: null, bestOf: 7, rated: false }],
]

describe('the match Start match saves', () => {
  it.each(choices)('is a match: %s', (_name, choice) => {
    expect(matchDraft(me, choice).kind).toBe('match')
  })

  it.each(choices)('puts the player starting it alone on the first side: %s', (_name, choice) => {
    const draft = matchDraft(me, choice)
    expect(draft.kind === 'match' && draft.sides[0]).toEqual([me])
  })

  it.each(choices)('puts the opponent, or no one, on the second side: %s', (_name, choice) => {
    const draft = matchDraft(me, choice)
    const expected = choice.opponent === null ? [] : [new Uint8Array(32).fill(2)]
    expect(draft.kind === 'match' && draft.sides[1]).toEqual(expected)
  })

  it.each(choices)('has the chosen length: %s', (_name, choice) => {
    const draft = matchDraft(me, choice)
    expect(draft.kind === 'match' && draft.bestOf).toBe(choice.bestOf)
  })

  it.each(choices)('is rated as chosen: %s', (_name, choice) => {
    const draft = matchDraft(me, choice)
    expect(draft.kind === 'match' && draft.rated).toBe(choice.rated)
  })
})
