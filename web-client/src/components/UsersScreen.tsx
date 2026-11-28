import { onlineManager, useInfiniteQuery, useQueryErrorResetBoundary } from '@tanstack/react-query'
import { Suspense, useSyncExternalStore } from 'react'
import { ErrorBoundary } from 'react-error-boundary'
import { isNetworkError } from '../lib/network-error.ts'
import { usersQuery } from './users-query.ts'
import { UserColumns } from './users/UserColumns.tsx'
import { UserCount } from './users/UserCount.tsx'
import { UserList } from './users/UserList.tsx'
import { UserListShell } from './users/UserListShell.tsx'
import { UsersLoadFailed } from './users/UsersLoadFailed.tsx'
import { UsersOffline } from './users/UsersOffline.tsx'
import { UserSkeletonRows } from './users/UserSkeletonRows.tsx'
import './users/users.css'

const subscribeOnline = (onChange: () => void) => onlineManager.subscribe(onChange)
const isOnline = () => onlineManager.isOnline()

// The users list, at /users: every player the server knows, A–Z. Skeleton rows while the first
// page loads; if it fails, an error with Retry instead of the list. Offline (TanStack Query's
// online state, or a request that got no response) with nothing loaded there is nothing to show;
// users already loaded stay. Try again, from TanStack's offline, tries anyway: the request then
// says whether the device is back. The header (the title, the count and, wide, the column
// labels) stays pinned to the top while the list scrolls under it (users.css).
export function UsersScreen() {
  const online = useSyncExternalStore(subscribeOnline, isOnline)
  // Whether the first page has arrived (an empty list is a page too), read from the cache only;
  // the list below does the fetching. Offline replaces the list only before then.
  const hasFirstPage = useInfiniteQuery({ ...usersQuery, enabled: false }).data !== undefined
  const { reset } = useQueryErrorResetBoundary()
  return (
    <div className="users-screen">
      <header className="users-screen__head">
        <div className="users-screen__intro">
          <h1 className="users-screen__title">Users</h1>
          <UserCount isOnline={online} />
        </div>
        <UserColumns />
      </header>
      {online || hasFirstPage ? (
        <ErrorBoundary
          onReset={reset}
          fallbackRender={({ error, resetErrorBoundary }) =>
            isNetworkError(error) ? (
              <UsersOffline onTryAgain={resetErrorBoundary} />
            ) : (
              <UsersLoadFailed onRetry={resetErrorBoundary} />
            )
          }
        >
          <Suspense
            fallback={
              <UserListShell isBusy>
                <UserSkeletonRows count={10} />
              </UserListShell>
            }
          >
            <UserList />
          </Suspense>
        </ErrorBoundary>
      ) : (
        <UsersOffline onTryAgain={() => onlineManager.setOnline(true)} />
      )}
    </div>
  )
}
