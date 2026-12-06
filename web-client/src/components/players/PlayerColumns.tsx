import { useInfiniteQuery } from '@tanstack/react-query'
import { type ReactNode } from 'react'
import { playersQuery } from '../players-query.ts'

// The players list's head row: the result count (`children`, PlayerCount) and, wide, the column
// labels beside it, over the columns they name, with the rule under the row that every list's
// column labels have (lists.css); wide, it is pinned under the screen's search field. The labels
// and the rule are there while there are rows or skeleton rows under them: once players have
// loaded, or while the first page loads. It watches the list's query, as PlayerCount does, since
// the header is outside the list's Suspense and error boundaries. The row is the same element
// either way, so the count's live region is never remounted. Each row's link already says what
// its values are, so the labels are hidden from assistive technology. `search` is the one the
// list is showing.
export function PlayerColumns({ search, children }: { search: string; children: ReactNode }) {
  const { data, isFetching } = useInfiniteQuery(playersQuery(search))
  const hasRows = data ? data.pages[0].players.length > 0 : isFetching

  return (
    <div className={hasRows ? 'list-columns player-columns' : 'list-count'}>
      {children}
      {hasRows && (
        <>
          <span className="player-columns__label player-columns__number" aria-hidden="true">
            Matches
          </span>
          <span className="player-columns__label player-columns__played" aria-hidden="true">
            Last played
          </span>
        </>
      )}
    </div>
  )
}
