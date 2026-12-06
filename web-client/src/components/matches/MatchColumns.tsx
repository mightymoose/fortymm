import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { type ReactNode } from 'react'
import { localMatchesQuery } from '../local-matches-query.ts'
import { type MatchesState, matchesQuery } from '../matches-query.ts'
import { GamesColumnLabel } from './GamesColumnLabel.tsx'
import { phoneMatchesKept } from './shown-matches.ts'

// The matches list's head row: the result count (`children`, MatchCount) and, at the end of the
// same row, the "Games" label (GamesColumnLabel), with the rule under the row that every list's
// column labels have (lists.css); wide, it is pinned under the screen's search field, as the
// players list's is. The label and the rule are there while there are rows or skeleton rows under them:
// once the server's matches have loaded and there are any, here or on this phone, or while the
// first page loads. Without the server's (offline, or it failed) the list draws its own label row,
// under what it says first. It watches the list's queries, as MatchCount does, since the header
// is outside the list's Suspense and error boundaries. The row is the same element either way, so
// the count's live region is never remounted. `search` and `state` are the ones the list is
// showing.
export function MatchColumns({
  search,
  state,
  children,
}: {
  search: string
  state: MatchesState
  children: ReactNode
}) {
  const { data, isFetching } = useInfiniteQuery(matchesQuery(search, state))
  const phone = phoneMatchesKept(useQuery(localMatchesQuery).data ?? [], search, state)
  const hasRows = data ? data.pages[0].matches.length > 0 || phone.length > 0 : isFetching
  return (
    <div className={hasRows ? 'list-columns match-columns' : 'list-count'}>
      {children}
      {hasRows && <GamesColumnLabel />}
    </div>
  )
}
