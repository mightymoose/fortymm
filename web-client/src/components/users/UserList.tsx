import { useSuspenseInfiniteQuery } from '@tanstack/react-query'
import { Alert } from '../../design-system/Alert.tsx'
import { Button } from '../../design-system/Button.tsx'
import { Icon } from '../../design-system/Icon.tsx'
import { EndOfList } from '../lists/EndOfList.tsx'
import { ListEnd } from '../lists/ListEnd.tsx'
import { useLoadOnView } from '../../lib/useLoadOnView.ts'
import { usersQuery } from '../users-query.ts'
import { useCount } from '../../lib/useCount.ts'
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
  const { data, hasNextPage, fetchNextPage, isFetchingNextPage, isFetchNextPageError } =
    useSuspenseInfiniteQuery(usersQuery(search))
  const { format, noun: usersNoun } = useCount({ one: 'user', other: 'users' })
  const endRef = useLoadOnView({
    canLoad: hasNextPage && !isFetchingNextPage && !isFetchNextPageError,
    load: fetchNextPage,
  })

  const users = data.pages.flatMap((page) => page.users)
  const { total } = data.pages[data.pages.length - 1]
  if (users.length === 0) {
    return search === '' ? (
      <UsersEmpty />
    ) : (
      <UsersNoResults search={search} onClearSearch={onClearSearch} />
    )
  }

  return (
    <>
      <UserListShell id={id} isBusy={isFetchingNextPage || isSearching}>
        {users.map((user) => (
          <UserRow key={user.id} user={user} search={search} />
        ))}
        {isFetchingNextPage && <UserSkeletonRows count={2} />}
      </UserListShell>
      <ListEnd ref={endRef}>
        {isFetchNextPageError ? (
          <Alert
            tone="error"
            title="Couldn’t load more users"
            actions={
              <Button
                variant="primary"
                size="sm"
                isPending={isFetchingNextPage}
                onPress={() => fetchNextPage()}
              >
                <Icon name="rotate-cw" />
                Retry
              </Button>
            }
          >
            The server didn’t answer. The <span className="num">{format(users.length)}</span>{' '}
            {usersNoun(users.length)} above are still here.
          </Alert>
        ) : hasNextPage ? (
          <>
            <Button
              variant="secondary"
              isPending={isFetchingNextPage}
              onPress={() => fetchNextPage()}
            >
              {isFetchingNextPage ? 'Loading more users…' : 'Load more users'}
            </Button>
            {!isFetchingNextPage && (
              <p className="fm-help">
                <span className="num">{format(users.length)}</span> of{' '}
                <span className="num">{format(total)}</span> shown
              </p>
            )}
          </>
        ) : (
          <EndOfList>
            End of list · <span className="num">{format(total)}</span> {usersNoun(total)}
          </EndOfList>
        )}
        <p className="fm-sr" role="status">
          {isFetchingNextPage ? 'Loading more users' : ''}
        </p>
      </ListEnd>
    </>
  )
}
