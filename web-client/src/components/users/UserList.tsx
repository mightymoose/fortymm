import { useSuspenseInfiniteQuery } from '@tanstack/react-query'
import { ListEnd } from '../lists/ListEnd.tsx'
import { usersQuery } from '../users-query.ts'
import { UserListShell } from './UserListShell.tsx'
import { UserRow } from './UserRow.tsx'
import { UserSkeletonRows } from './UserSkeletonRows.tsx'
import { UsersEmpty } from './UsersEmpty.tsx'
import { UsersNoResults } from './UsersNoResults.tsx'

// Every user whose username contains `search` (every user, with none), a page at a time
// (suspends until the first page is in). The next page loads once the list's end is scrolled
// near, or from Load more; its rows are added below, so the scroll position and focus stay put.
// If it fails, the rows loaded so far stay, with Retry after them. `isSearching` is while a newer
// search than `search` loads: these rows stay until it is in, and the list is busy.
export function UserList({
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
  const query = useSuspenseInfiniteQuery(usersQuery(search))
  const users = query.data.pages.flatMap((page) => page.users)
  const { total } = query.data.pages[query.data.pages.length - 1]
  if (users.length === 0) {
    return search === '' ? (
      <UsersEmpty />
    ) : (
      <UsersNoResults search={search} onClearSearch={onClearSearch} />
    )
  }

  return (
    <>
      <UserListShell id={id} isBusy={query.isFetchingNextPage || isSearching}>
        {users.map((user) => (
          <UserRow key={user.id} user={user} search={search} />
        ))}
        {query.isFetchingNextPage && <UserSkeletonRows count={2} />}
      </UserListShell>
      <ListEnd
        noun={{ one: 'user', other: 'users' }}
        shown={users.length}
        total={total}
        hasNextPage={query.hasNextPage}
        isFetchingNextPage={query.isFetchingNextPage}
        isFetchNextPageError={query.isFetchNextPageError}
        fetchNextPage={query.fetchNextPage}
      />
    </>
  )
}
