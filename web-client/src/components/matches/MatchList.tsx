import { useSuspenseInfiniteQuery } from '@tanstack/react-query'
import { ListEnd } from '../lists/ListEnd.tsx'
import { type MatchesState, matchesQuery } from '../matches-query.ts'
import { MatchesEmpty } from './MatchesEmpty.tsx'
import { MatchesNoResults } from './MatchesNoResults.tsx'
import { MatchListRow } from './MatchListRow.tsx'
import { MatchListShell } from './MatchListShell.tsx'
import { MatchSkeletonRows } from './MatchSkeletonRows.tsx'

// The matches with a player whose username contains `search` (every match, with none) that
// `state` keeps, newest first, a page at a time (suspends until the first page is in). The next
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
  const matches = query.data.pages.flatMap((page) => page.matches)
  const { total } = query.data.pages[query.data.pages.length - 1]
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
