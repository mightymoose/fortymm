import { useInfiniteQuery } from '@tanstack/react-query'
import { ResultCount } from '../lists/ResultCount.tsx'
import { playersQuery } from '../players-query.ts'
import { useCount } from '../../lib/useCount.ts'

// The players list's result count: how many players the server has, or how many match the
// search, once it has said; "Loading players…" while the first page loads, or "Searching for
// “mee”…" while a search does, the list still showing `shownSearch`'s; nothing while there is nothing to count
// (offline with none loaded, or the first page failed). With no players, or none matching, the
// list's empty state already says so in its heading, so the count says it to assistive technology
// only: the heading isn't a live region, so this is how the news is heard, once. It watches the
// list's query, outside the list's Suspense and error boundaries, so the live region stays put
// while the list below changes.
export function PlayerCount({
  isOnline,
  search,
  shownSearch,
}: {
  isOnline: boolean
  search: string
  shownSearch: string
}) {
  const { data, isFetching } = useInfiniteQuery(playersQuery(shownSearch))
  const { format, noun: players } = useCount({ one: 'player', other: 'players' })
  // The verb agrees with the count too: "1 player matches", "5 players match".
  const { noun: verb } = useCount({ one: 'matches', other: 'match' })
  const loading = (
    <ResultCount isBusy>
      {search === '' ? 'Loading players…' : <>Searching for “{search}”…</>}
    </ResultCount>
  )
  if (search !== shownSearch) return loading
  if (!isOnline && !data) return <ResultCount />
  if (!data) return isFetching ? loading : <ResultCount />

  const { total } = data.pages[data.pages.length - 1]
  if (search === '') {
    return (
      <ResultCount>
        {total === 0 ? (
          <span className="fm-sr">No players yet</span>
        ) : (
          <>
            <span className="num">{format(total)}</span> {players(total)}
          </>
        )}
      </ResultCount>
    )
  }
  return (
    <ResultCount>
      {total === 0 ? (
        <span className="fm-sr">No players match “{search}”</span>
      ) : (
        <>
          <span className="num">{format(total)}</span> {players(total)} {verb(total)} “{search}”
        </>
      )}
    </ResultCount>
  )
}
