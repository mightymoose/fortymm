import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { localMatchesQuery } from '../local-matches-query.ts'
import { type MatchesState, matchesQuery } from '../matches-query.ts'
import { GamesColumnLabel } from './GamesColumnLabel.tsx'
import { phoneMatchesKept } from './shown-matches.ts'

// The matches list's column label (GamesColumnLabel), over the rows; wide, pinned under the
// screen's search field, as the users list's labels are (lists.css). Shown while there are rows or skeleton rows under it: once the server's
// matches have loaded and there are any, here or on this phone, or while the first page loads.
// Without the server's (offline, or it failed) the list draws its own, under what it says first.
// It watches the list's queries, as MatchCount does, since the header is outside the list's
// Suspense and error boundaries. `search` and `state` are the ones the list is showing.
export function MatchColumns({ search, state }: { search: string; state: MatchesState }) {
  const { data, isFetching } = useInfiniteQuery(matchesQuery(search, state))
  const phone = phoneMatchesKept(useQuery(localMatchesQuery).data ?? [], search, state)
  const hasRows = data ? data.pages[0].matches.length > 0 || phone.length > 0 : isFetching
  return hasRows ? <GamesColumnLabel /> : null
}
