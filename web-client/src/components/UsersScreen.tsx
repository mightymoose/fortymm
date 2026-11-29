import { useInfiniteQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useDeferredValue, useId, useRef } from 'react'
import { useOnline } from '../lib/useOnline.ts'
import { ListBoundary } from './lists/ListBoundary.tsx'
import { ListLoadFailed } from './lists/ListLoadFailed.tsx'
import { ListOffline } from './lists/ListOffline.tsx'
import { SearchField } from './lists/SearchField.tsx'
import { usersQuery } from './users-query.ts'
import { UserColumns } from './users/UserColumns.tsx'
import { UserCount } from './users/UserCount.tsx'
import { UserList } from './users/UserList.tsx'
import { UserListShell } from './users/UserListShell.tsx'
import { UserSkeletonRows } from './users/UserSkeletonRows.tsx'
import './users/users.css'

// The users list, at /users: every player the server knows, A–Z. Skeleton rows while the first
// page loads; if it fails, an error with Retry instead of the list; offline with nothing loaded,
// a message that says so (ListBoundary). Only the search field stays pinned to the top while the
// list scrolls under it (wide, the head row too, under the field: the count and the column labels
// beside it, UserColumns); the title scrolls away (lists.css, users.css). The field's label is only its accessible name, so it takes no
// room; its placeholder says what to type.
//
// The search is the URL's `?q=`, so back and reload keep it; typing replaces the history entry
// rather than adding one per keystroke. The list shows a deferred copy of it: a new search's
// first page suspends in a background render, so React keeps the last search's rows on screen
// (no skeleton) until it is in, and the search is in progress while the two differ. Offline the
// field is disabled, since a search needs the server.
export function UsersScreen() {
  const online = useOnline()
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

  const setQ = (value: string) =>
    navigate({ search: { q: value === '' ? undefined : value }, replace: true })
  const clearSearch = () => {
    setQ('')
    fieldRef.current?.focus()
  }
  const offline = (onTryAgain: () => void) => (
    <ListOffline onTryAgain={onTryAgain}>
      Users load from the server, so there’s nothing to show until this device is back online.
    </ListOffline>
  )
  return (
    <div className="list-screen">
      <h1 className="list-screen__title">Users</h1>
      <div className="list-pin">
        <SearchField
          label="Search by username"
          isLabelHidden
          placeholder="Username"
          value={q}
          onChange={setQ}
          controls={listId}
          isDisabled={!online}
          description={online ? undefined : 'Search needs a connection.'}
          inputRef={fieldRef}
        />
      </div>
      <UserColumns search={shownSearch}>
        <UserCount isOnline={online} search={search} shownSearch={shownSearch} />
      </UserColumns>
      <ListBoundary
        hasFirstPage={hasFirstPage}
        resetKeys={[shownSearch]}
        skeleton={
          <UserListShell id={listId} isBusy>
            <UserSkeletonRows count={10} />
          </UserListShell>
        }
        offline={offline}
        loadFailed={(onRetry) => <ListLoadFailed title="Couldn’t load users" onRetry={onRetry} />}
      >
        <UserList
          id={listId}
          search={shownSearch}
          isSearching={search !== shownSearch}
          onClearSearch={clearSearch}
        />
      </ListBoundary>
    </div>
  )
}
