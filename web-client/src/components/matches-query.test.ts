import { describe, expect, it } from 'vitest'
import { fakeMatch, fakePlayer, matchResource } from '../mocks/matches.ts'
import { type MatchResource, matchesDocument } from './matches-query.ts'

// A page holding one match, as the api writes it.
function documentWith(resource: MatchResource) {
  return {
    data: [resource],
    meta: { page: { total: 1 } },
    links: { self: '/api/v1/matches', next: null },
  }
}

// The resource of a match between `sides`, as the api writes it.
function resourceWith(sides: [number, number]): MatchResource {
  const players = (count: number) => Array.from({ length: count }, () => fakePlayer())
  const resource = matchResource(
    fakeMatch({ status: 'scoring', sides: [[fakePlayer()], [fakePlayer()]] }),
  )
  const [first, second] = resource.attributes.sides
  return {
    ...resource,
    attributes: {
      ...resource.attributes,
      sides: [
        { ...first, players: players(sides[0]) },
        { ...second, players: players(sides[1]) },
      ],
    },
  }
}

describe('matchesDocument', () => {
  it.each([
    ['the second side', [1, 0]],
    ['the first side', [0, 1]],
    ['the second side, against a pair', [2, 0]],
  ] as const)('reads a match with no players on %s', (_name, sides) => {
    expect(matchesDocument.safeParse(documentWith(resourceWith([...sides]))).success).toBe(true)
  })

  it('refuses a match with no players on either side', () => {
    expect(matchesDocument.safeParse(documentWith(resourceWith([0, 0]))).success).toBe(false)
  })
})
