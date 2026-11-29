import { onlineManager, useInfiniteQuery, useQueryErrorResetBoundary } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Suspense, useDeferredValue, useId, useRef, useSyncExternalStore } from 'react'
import { ErrorBoundary } from 'react-error-boundary'
import { isNetworkError } from '../lib/network-error.ts'
import { SearchField } from './lists/SearchField.tsx'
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
// says whether the device is back. The header (the title, the search field, the count and, wide,
// the column labels) stays pinned to the top while the list scrolls under it (users.css).
//
// The search is the URL's `?q=`, so back and reload keep it; typing replaces the history entry
// rather than adding one per keystroke. The list shows a deferred copy of it: a new search's
// first page suspends in a background render, so React keeps the last search's rows on screen
// (no skeleton) until it is in, and the search is in progress while the two differ. Offline the
// field is disabled, since a search needs the server.
export function UsersScreen() {
  const online = useSyncExternalStore(subscribeOnline, isOnline)
  const { q = '' } = useSearch({ from: '/_app/users/' })
  const navigate = useNavigate({ from: '/users/' })
  const search = q.trim()
  const shownSearch = useDeferredValue(search)
  const listId = useId()
  const fieldRef = useRef<HTMLInputElement>(null)
  // Whether the first page has arrived (an empty list is a page too), read from the cache only;
  // the list below does the fetching. Offline replaces the list only before then.
  const hasFirstPage =
    useInfiniteQuery({ ...usersQuery(shownSearch), enabled: false }).data !== undefined
  const { reset } = useQueryErrorResetBoundary()

  const setQ = (value: string) =>
    navigate({ search: { q: value === '' ? undefined : value }, replace: true })
  const clearSearch = () => {
    setQ('')
    fieldRef.current?.focus()
  }
  return (
    <div className="users-screen">
      <header className="users-screen__head">
        <div className="users-screen__intro">
          <h1 className="users-screen__title">Users</h1>
          <SearchField
            label="Search by username"
            placeholder="Username"
            value={q}
            onChange={setQ}
            controls={listId}
            isDisabled={!online}
            description={online ? undefined : 'Search needs a connection.'}
            inputRef={fieldRef}
          />
          <UserCount isOnline={online} search={search} shownSearch={shownSearch} />
        </div>
        <UserColumns search={shownSearch} />
      </header>
      {online || hasFirstPage ? (
        <ErrorBoundary
          onReset={reset}
          resetKeys={[shownSearch]}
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
              <UserListShell id={listId} isBusy>
                <UserSkeletonRows count={10} />
              </UserListShell>
            }
          >
            <UserList
              id={listId}
              search={shownSearch}
              isSearching={search !== shownSearch}
              onClearSearch={clearSearch}
            />
          </Suspense>
        </ErrorBoundary>
      ) : (
        <UsersOffline onTryAgain={() => onlineManager.setOnline(true)} />
      )}
    </div>
  )
}
