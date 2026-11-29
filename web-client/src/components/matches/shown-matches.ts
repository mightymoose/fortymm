import { findIgnoringCase } from '../../lib/find-ignoring-case.ts'
import { type Match, type MatchesState, newestFirst } from '../matches-query.ts'

// The matches saved on this phone that a list with `search` and `state` keeps, as the server keeps
// its own: a player's username (as shown) contains the search, ignoring case. A state filter keeps
// none, since a match the server hasn't got is neither official nor waiting on a signature.
export function phoneMatchesKept(phone: Match[], search: string, state: MatchesState) {
  if (state !== 'all') return []
  if (search === '') return phone
  return phone.filter((match) =>
    match.sides.some((side) => side.players.some((p) => findIgnoringCase(p.username, search))),
  )
}

// The rows a list shows from the server's pages loaded so far (newest first) and the phone's
// matches it keeps, and how many of those the server hasn't got: `notSent`.
//
// A phone match carries the id the server will give it, so once the server's row for it is loaded
// the server's row is shown instead, in the same place under the same key. Until the last page is
// in, a phone match shows only if it sorts before the oldest server row loaded, so the next page
// never makes it jump. `notSent` counts the phone matches not among the loaded server rows: one
// the server has, on a page not loaded yet, is counted too.
export function shownMatches(server: Match[], hasNextPage: boolean, phone: Match[]) {
  const onServer = new Set(server.map((match) => match.id))
  const unsent = phone.filter((match) => !onServer.has(match.id))
  const oldest = server.at(-1)
  const inRange =
    hasNextPage && oldest !== undefined
      ? unsent.filter((match) => newestFirst(match, oldest) < 0)
      : unsent
  return { rows: [...server, ...inRange].sort(newestFirst), notSent: unsent.length }
}
