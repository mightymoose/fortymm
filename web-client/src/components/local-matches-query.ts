import { queryOptions } from '@tanstack/react-query'
import { type Core, loadCore } from '../core/load-core.ts'
import { type LocalMatchRow, readLocalMatches } from '../device/local-matches.ts'
import { type Match, newestFirst, type Player } from './matches-query.ts'

// The suffix a generated username has before the server confirms it.
const provisionalSuffixLength = 4

function bytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
}

function matchOf({ id, playedAt, bestOf, rated, sides }: LocalMatchRow, core: Core): Match {
  const playerOf = ({ id, username }: { id: string; username?: string }): Player =>
    username === undefined
      ? { id, username: core.username(bytes(id), provisionalSuffixLength), provisional: true }
      : { id, username }
  const sideOf = (side: LocalMatchRow['sides'][number]) => ({
    players: side.players.map(playerOf),
    gamesWon: side.gamesWon,
  })
  return {
    id,
    playedAt,
    bestOf,
    rated,
    sides: [sideOf(sides[0]), sideOf(sides[1])],
    status: { kind: 'onThisPhone' },
  }
}

// The matches saved on this phone (src/device/local-matches.ts) as the lists show matches, newest
// first. It needs no network, so it runs offline too. If they can't be read (storage the browser
// refuses, or the core's wasm won't load) the lists go on with the server's alone, so it never
// fails.
export const localMatchesQuery = queryOptions({
  queryKey: ['local-matches'],
  queryFn: async (): Promise<Match[]> => {
    try {
      const rows = await readLocalMatches()
      if (rows.length === 0) return []
      const core = await loadCore()
      return rows.map((row) => matchOf(row, core)).sort(newestFirst)
    } catch {
      return []
    }
  },
  networkMode: 'always',
})
