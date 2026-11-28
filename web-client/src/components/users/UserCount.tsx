import { useInfiniteQuery } from '@tanstack/react-query'
import { ResultCount } from '../lists/ResultCount.tsx'
import { usersQuery } from '../users-query.ts'
import { useUserNumbers } from './numbers.ts'

// The users list's result count: how many users the server has, once it has said; "Loading
// users…" while the first page loads; nothing while there is nothing to count (offline with none
// loaded, or the first page failed). It watches the same query as the list, outside the list's
// Suspense and error boundaries, so the live region stays put while the list below it changes.
export function UserCount({ isOnline }: { isOnline: boolean }) {
  const { data, isFetching } = useInfiniteQuery(usersQuery)
  const { format, users } = useUserNumbers()
  if (!isOnline && !data) return <ResultCount />
  if (!data) return <ResultCount isBusy={isFetching}>{isFetching && 'Loading users…'}</ResultCount>

  const { total } = data.pages[data.pages.length - 1].meta
  return (
    <ResultCount>
      {total === 0 ? (
        'No users yet'
      ) : (
        <>
          <span className="num">{format(total)}</span> {users(total)}
        </>
      )}
    </ResultCount>
  )
}
