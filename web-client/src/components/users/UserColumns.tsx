import { useInfiniteQuery } from '@tanstack/react-query'
import { usersQuery } from '../users-query.ts'

// The users list's column labels, wide only (users.css), at the foot of the screen's pinned
// header so they stay over the rows. Shown while there are rows or skeleton rows under them: once
// users have loaded, or while the first page loads. It watches the list's query, as UserCount
// does, since the header is outside the list's Suspense and error boundaries. Each row's link
// already says what its values are, so these are hidden from assistive technology. `search` is
// the one the list is showing.
export function UserColumns({ search }: { search: string }) {
  const { data, isFetching } = useInfiniteQuery(usersQuery(search))
  const hasRows = data ? data.pages[0].users.length > 0 : isFetching
  if (!hasRows) return null

  return (
    <div className="user-columns" aria-hidden="true">
      <span />
      <span>Username</span>
      <span>Account</span>
      <span className="user-columns__number">Matches</span>
      <span>Last played</span>
      <span />
    </div>
  )
}
