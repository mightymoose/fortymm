import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useCount } from '../../lib/useCount.ts'
import { ResultCount } from '../lists/ResultCount.tsx'
import { localMatchesQuery } from '../local-matches-query.ts'
import { type MatchesState, matchesQuery } from '../matches-query.ts'
import { noMatchesTitle } from './no-matches-title.ts'
import { phoneMatchesKept, shownMatches } from './shown-matches.ts'

// The matches list's result count: how many matches there are, or how many the search and state
// filter keep, once the server has said ("41 matches", "5 matches with a player matching “lin”"),
// counting those saved on this phone that it hasn't got and saying how many those are
// ("44 matches · 3 not sent yet"); "Loading matches…" while the first page loads, or "Searching
// for “lin”…" while a search does. Without the server's (offline, or it failed), the matches on
// this phone ("3 matches on this phone"), or nothing if none are saved. With none at all, or none
// that the search and filter keep, the list's empty state already says so in its heading, so the
// count says it to assistive technology only: the heading isn't a live region, so this is how the
// news is heard, once. `shownSearch` and `state`
// are what the list is showing; while `search` differs from it, or `isFiltering` (a new state
// filter loads), it is loading. It watches the list's queries, outside the list's Suspense and
// error boundaries, so the live region stays put while the list below changes.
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
  const { data, isFetching, hasNextPage } = useInfiniteQuery(matchesQuery(shownSearch, state))
  const saved = useQuery(localMatchesQuery).data ?? []
  const phone = phoneMatchesKept(saved, shownSearch, state)
  const { format, noun } = useCount({ one: 'match', other: 'matches' })
  const matching = search === '' ? null : <> with a player matching “{search}”</>
  const loading = (
    <ResultCount isBusy>
      {search === '' ? 'Loading matches…' : <>Searching for “{search}”…</>}
    </ResultCount>
  )
  if (search !== shownSearch || isFiltering) return loading
  if (!data) {
    if (isOnline && isFetching) return loading
    if (saved.length === 0) return <ResultCount />
    if (phone.length === 0) {
      return (
        <ResultCount>
          <span className="fm-sr">{noMatchesTitle(search, state, true)}</span>
        </ResultCount>
      )
    }
    return (
      <ResultCount>
        <span className="num">{format(phone.length)}</span> {noun(phone.length)} on this phone
        {matching}
      </ResultCount>
    )
  }

  const { notSent } = shownMatches(
    data.pages.flatMap((page) => page.matches),
    hasNextPage,
    phone,
  )
  const total = data.pages[data.pages.length - 1].total + notSent
  if (total === 0) {
    return (
      <ResultCount>
        <span className="fm-sr">
          {search === '' && state === 'all' ? 'No matches yet' : noMatchesTitle(search, state)}
        </span>
      </ResultCount>
    )
  }
  return (
    <ResultCount>
      <span className="num">{format(total)}</span> {noun(total)}
      {matching}
      {notSent > 0 && (
        <>
          {' '}
          · <span className="num">{format(notSent)}</span> not sent yet
        </>
      )}
    </ResultCount>
  )
}
