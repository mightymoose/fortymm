import { useInfiniteQuery } from '@tanstack/react-query'
import { useCount } from '../../lib/useCount.ts'
import { ResultCount } from '../lists/ResultCount.tsx'
import { type MatchesState, matchesQuery } from '../matches-query.ts'
import { noMatchesTitle } from './no-matches-title.ts'

// The matches list's result count: how many matches the server has, or how many the search and
// state filter keep, once it has said ("41 matches", "5 matches with a player matching “lin”");
// "Loading matches…" while the first page loads, or "Searching for “lin”…" while a search does;
// nothing while there is nothing to count (offline with none loaded, or the first page failed).
// `shownSearch` and `state` are what the list is showing; while `search` differs from it, or
// `isFiltering` (a new state filter loads), it is loading. It watches the list's query, outside the
// list's Suspense and error boundaries, so the live region stays put while the list below changes.
export function MatchCount({
  isOnline,
  search,
  shownSearch,
  state,
  isFiltering,
}: {
  isOnline: boolean
  search: string
  shownSearch: string
  state: MatchesState
  isFiltering: boolean
}) {
  const { data, isFetching } = useInfiniteQuery(matchesQuery(shownSearch, state))
  const { format, noun } = useCount({ one: 'match', other: 'matches' })
  const loading = (
    <ResultCount isBusy>
      {search === '' ? 'Loading matches…' : <>Searching for “{search}”…</>}
    </ResultCount>
  )
  if (search !== shownSearch || isFiltering) return loading
  if (!isOnline && !data) return <ResultCount />
  if (!data) return isFetching ? loading : <ResultCount />

  const { total } = data.pages[data.pages.length - 1]
  if (total === 0) {
    return (
      <ResultCount>
        {search === '' && state === 'all' ? 'No matches yet' : noMatchesTitle(search, state)}
      </ResultCount>
    )
  }
  return (
    <ResultCount>
      <span className="num">{format(total)}</span> {noun(total)}
      {search !== '' && <> with a player matching “{search}”</>}
    </ResultCount>
  )
}
