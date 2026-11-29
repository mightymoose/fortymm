import { useInfiniteQuery } from '@tanstack/react-query'
import { type MatchesState, matchesQuery } from '../matches-query.ts'

// The matches list's column label, "Games" over the games boxes, at the foot of the screen's
// pinned header so it stays over the rows. Shown while there are rows or skeleton rows under it:
// once matches have loaded, or while the first page loads. It watches the list's query, as
// MatchCount does, since the header is outside the list's Suspense and error boundaries. Each
// row's link already says "Games won", so this is hidden from assistive technology. `search` and
// `state` are the ones the list is showing.
export function MatchColumns({ search, state }: { search: string; state: MatchesState }) {
  const { data, isFetching } = useInfiniteQuery(matchesQuery(search, state))
  const hasRows = data ? data.pages[0].matches.length > 0 : isFetching
  if (!hasRows) return null

  return (
    <div className="fm-match match-columns" data-state="final" aria-hidden="true">
      <div className="fm-match__p fm-match__cols">
        <span />
        <span />
        <span>Games</span>
      </div>
    </div>
  )
}
