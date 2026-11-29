import { useInfiniteQuery } from '@tanstack/react-query'
import { type ReactNode } from 'react'
import { usersQuery } from '../users-query.ts'

// The users list's head row: the result count (`children`, UserCount) and, wide, the column
// labels beside it, over the columns they name, with the rule under the row that every list's
// column labels have (lists.css); wide, it is pinned under the screen's search field. The labels
// and the rule are there while there are rows or skeleton rows under them: once users have
// loaded, or while the first page loads. It watches the list's query, as UserCount does, since
// the header is outside the list's Suspense and error boundaries. The row is the same element
// either way, so the count's live region is never remounted. Each row's link already says what
// its values are, so the labels are hidden from assistive technology. `search` is the one the
// list is showing.
export function UserColumns({ search, children }: { search: string; children: ReactNode }) {
  const { data, isFetching } = useInfiniteQuery(usersQuery(search))
  const hasRows = data ? data.pages[0].users.length > 0 : isFetching

  return (
    <div className={hasRows ? 'list-columns user-columns' : 'list-count'}>
      {children}
      {hasRows && (
        <>
          <span className="user-columns__label" aria-hidden="true">
            Account
          </span>
          <span className="user-columns__label user-columns__number" aria-hidden="true">
            Matches
          </span>
          <span className="user-columns__label user-columns__played" aria-hidden="true">
            Last played
          </span>
        </>
      )}
    </div>
  )
}
