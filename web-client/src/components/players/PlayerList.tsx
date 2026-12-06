import { useSuspenseInfiniteQuery } from '@tanstack/react-query'
import { ListEnd } from '../lists/ListEnd.tsx'
import { playersQuery } from '../players-query.ts'
import { PlayerListShell } from './PlayerListShell.tsx'
import { PlayerRow } from './PlayerRow.tsx'
import { PlayerSkeletonRows } from './PlayerSkeletonRows.tsx'
import { PlayersEmpty } from './PlayersEmpty.tsx'
import { PlayersNoResults } from './PlayersNoResults.tsx'

// Every player whose username contains `search` (every player, with none), a page at a time
// (suspends until the first page is in). The next page loads once the list's end is scrolled
// near, or from Load more; its rows are added below, so the scroll position and focus stay put.
// If it fails, the rows loaded so far stay, with Retry after them. `isSearching` is while a newer
// search than `search` loads: these rows stay until it is in, and the list is busy.
export function PlayerList({
  id,
  search,
  isSearching,
  onClearSearch,
}: {
  id: string
  search: string
  isSearching: boolean
  onClearSearch: () => void
}) {
  const query = useSuspenseInfiniteQuery(playersQuery(search))
  const players = query.data.pages.flatMap((page) => page.players)
  const { total } = query.data.pages[query.data.pages.length - 1]
  if (players.length === 0) {
    return search === '' ? (
      <PlayersEmpty />
    ) : (
      <PlayersNoResults search={search} onClearSearch={onClearSearch} />
    )
  }

  return (
    <>
      <PlayerListShell id={id} isBusy={query.isFetchingNextPage || isSearching}>
        {players.map((player) => (
          <PlayerRow key={player.id} player={player} search={search} />
        ))}
        {query.isFetchingNextPage && <PlayerSkeletonRows count={2} />}
      </PlayerListShell>
      <ListEnd
        noun={{ one: 'player', other: 'players' }}
        shown={players.length}
        total={total}
        hasNextPage={query.hasNextPage}
        isFetchingNextPage={query.isFetchingNextPage}
        isFetchNextPageError={query.isFetchNextPageError}
        fetchNextPage={query.fetchNextPage}
      />
    </>
  )
}
