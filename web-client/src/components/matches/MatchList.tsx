import { useSuspenseInfiniteQuery, useSuspenseQuery } from '@tanstack/react-query'
import { ListEnd } from '../lists/ListEnd.tsx'
import { localMatchesQuery } from '../local-matches-query.ts'
import { type MatchesState, matchesQuery } from '../matches-query.ts'
import { MatchesEmpty } from './MatchesEmpty.tsx'
import { MatchesNoResults } from './MatchesNoResults.tsx'
import { MatchListRow } from './MatchListRow.tsx'
import { MatchListShell } from './MatchListShell.tsx'
import { MatchSkeletonRows } from './MatchSkeletonRows.tsx'
import { phoneMatchesKept, shownMatches } from './shown-matches.ts'

// The matches with a player whose username contains `search` (every match, with none) that
// `state` keeps, newest first, a page at a time (suspends until the first page is in), with the
// matches saved on this phone that the server hasn't got among them (shownMatches). The next
// page loads once the list's end is scrolled near, or from Load more (ListEnd). `isBusy` is while
// a newer search or filter than these loads: these rows stay until it is in. `me` is this
// device's player id, if it has one.
export function MatchList({
  id,
  search,
  state,
  me,
  isBusy,
  onClearSearch,
  onShowAll,
}: {
  id: string
  search: string
  state: MatchesState
  me: string | undefined
  isBusy: boolean
  onClearSearch: () => void
  onShowAll: () => void
}) {
  const query = useSuspenseInfiniteQuery(matchesQuery(search, state))
  const phone = phoneMatchesKept(useSuspenseQuery(localMatchesQuery).data, search, state)
  const { rows: matches, notSent } = shownMatches(
    query.data.pages.flatMap((page) => page.matches),
    query.hasNextPage,
    phone,
  )
  const total = query.data.pages[query.data.pages.length - 1].total + notSent
  if (matches.length === 0) {
    return search === '' && state === 'all' ? (
      <MatchesEmpty />
    ) : (
      <MatchesNoResults
        search={search}
        state={state}
        onClearSearch={onClearSearch}
        onShowAll={onShowAll}
      />
    )
  }

  return (
    <>
      <MatchListShell id={id} isBusy={query.isFetchingNextPage || isBusy}>
        {matches.map((match) => (
          <MatchListRow key={match.id} match={match} search={search} me={me} />
        ))}
        {query.isFetchingNextPage && <MatchSkeletonRows count={2} />}
      </MatchListShell>
      <ListEnd
        noun={{ one: 'match', other: 'matches' }}
        shown={matches.length}
        total={total}
        hasNextPage={query.hasNextPage}
        isFetchingNextPage={query.isFetchingNextPage}
        isFetchNextPageError={query.isFetchNextPageError}
        fetchNextPage={query.fetchNextPage}
      />
    </>
  )
}
