import { useInfiniteQuery } from '@tanstack/react-query'
import { usersQuery } from '../users-query.ts'

// The users list's column labels, wide only (users.css), pinned under the screen's search field so
// they stay over the rows, as every list's are (lists.css). Shown while there are rows or skeleton rows under them: once
// users have loaded, or while the first page loads. It watches the list's query, as UserCount
// does, since the header is outside the list's Suspense and error boundaries. Each row's link
// already says what its values are, so these are hidden from assistive technology. `search` is
// the one the list is showing.
export function UserColumns({ search }: { search: string }) {
  const { data, isFetching } = useInfiniteQuery(usersQuery(search))
  const hasRows = data ? data.pages[0].users.length > 0 : isFetching
  if (!hasRows) return null

  return (
    <div className="list-columns user-columns" aria-hidden="true">
      <span />
      <span>Username</span>
      <span>Account</span>
      <span className="user-columns__number">Matches</span>
      <span className="user-columns__played">Last played</span>
      <span />
    </div>
  )
}
