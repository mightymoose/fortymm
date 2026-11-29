import { useInfiniteQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { useDeferredValue, useEffect, useId, useRef } from 'react'
import { subscribeLocalMatches } from '../device/local-matches.ts'
import { ButtonLink } from '../design-system/ButtonLink.tsx'
import { Icon } from '../design-system/Icon.tsx'
import { whoamiQuery } from '../device/whoami-query.ts'
import { useOnline } from '../lib/useOnline.ts'
import { ListBoundary } from './lists/ListBoundary.tsx'
import { SearchField } from './lists/SearchField.tsx'
import { localMatchesQuery } from './local-matches-query.ts'
import { type MatchesState, matchesQuery } from './matches-query.ts'
import { MatchColumns } from './matches/MatchColumns.tsx'
import { MatchCount } from './matches/MatchCount.tsx'
import { MatchesLoadFailed } from './matches/MatchesLoadFailed.tsx'
import { MatchesOffline } from './matches/MatchesOffline.tsx'
import { MatchList } from './matches/MatchList.tsx'
import { MatchListShell } from './matches/MatchListShell.tsx'
import { MatchSkeletonRows } from './matches/MatchSkeletonRows.tsx'
import { SignatureFlash } from './matches/SignatureFlash.tsx'
import './matches/matches.css'

// The address's filter as the query has it. Needs my signature is the matches waiting on this
// device's player, so with no player (no identity) there is no such filter.
function stateOf(filter: 'needs-my-signature' | undefined, me: string | undefined): MatchesState {
  return filter === 'needs-my-signature' && me !== undefined ? { awaitingSignatureFrom: me } : 'all'
}

// The matches list, at /matches: every match the server can show, newest first, as the users list
// shows users (UsersScreen), with the matches saved on this phone that the server hasn't got among
// them: skeleton rows while the first page loads, an error with Retry if it fails, and offline
// with nothing loaded (ListBoundary), the matches on this phone alone. As on the users list, only
// the search field stays pinned to the top while the list scrolls under it (wide, the "Games"
// label too, under the field); the title, the signature flash under it (SignatureFlash) and the
// count scroll away (lists.css). The field's label is only its accessible name; its placeholder
// says what to type. Beside the title, New match, shown only where the bottom bar (which has its
// own) isn't (matches.css).
//
// The search is the address's `?q=` and the filter (only the matches needing this device's
// player's signature, from the flash's Review) its `?state=`, so back and reload keep them; typing
// replaces the history entry, and Review and All matches add one. The list shows deferred copies
// of both, so the last rows stay on screen while new ones load. This device's player (whoamiQuery) says which matches need its signature. Offline the
// search looks only through the matches on this phone; none of those waits on a signature.
export function MatchesScreen() {
  const online = useOnline()
  const queryClient = useQueryClient()
  useEffect(() => {
    const reread = () => queryClient.invalidateQueries({ queryKey: localMatchesQuery.queryKey })
    return subscribeLocalMatches(reread)
  }, [queryClient])
  const { q = '', state: filter } = useSearch({ from: '/_app/matches/' })
  const navigate = useNavigate({ from: '/matches/' })
  const whoami = useSuspenseQuery(whoamiQuery).data
  const me = whoami.ok ? whoami.identity.playerId : undefined
  const search = q.trim()
  const shownSearch = useDeferredValue(search)
  const shownFilter = useDeferredValue(filter)
  const state = stateOf(shownFilter, me)
  const listId = useId()
  const fieldRef = useRef<HTMLInputElement>(null)
  // Whether the first page has arrived (an empty list is a page too), read from the cache only;
  // the list below does the fetching. Offline replaces the list only before then.
  const hasFirstPage =
    useInfiniteQuery({ ...matchesQuery(shownSearch, state), enabled: false }).data !== undefined

  const setQ = (value: string) =>
    navigate({ search: (prev) => ({ ...prev, q: value === '' ? undefined : value }), replace: true })
  const showAll = () => navigate({ search: (prev) => ({ ...prev, state: undefined }) })
  // Filtered to the matches waiting on this device's player, the list is its own view: its own
  // title, and a way back to every match where breadcrumbs go, instead of the flash.
  const isToSign = filter === 'needs-my-signature' && me !== undefined
  const clearSearch = () => {
    setQ('')
    fieldRef.current?.focus()
  }
  return (
    <div className="list-screen">
      {isToSign && (
        <nav className="fm-crumbs matches-crumbs" aria-label="Breadcrumb">
          <Link to="/matches" search={{ q: q === '' ? undefined : q }}>
            <span aria-hidden="true">←</span> All matches
          </Link>
        </nav>
      )}
      <div className="matches-head">
        <h1 className="list-screen__title">{isToSign ? 'Matches to sign' : 'Matches'}</h1>
        <ButtonLink variant="primary" to="/matches/new">
          <Icon name="plus" />
          New match
        </ButtonLink>
      </div>
      {!isToSign && (
        <SignatureFlash
          me={me}
          onReview={() => navigate({ search: (prev) => ({ ...prev, state: 'needs-my-signature' }) })}
        />
      )}
      <div className="list-pin">
        <SearchField
          label="Search by player"
          isLabelHidden
          placeholder="Username"
          value={q}
          onChange={setQ}
          controls={listId}
          description={online ? undefined : 'Offline: searching matches on this phone only.'}
          inputRef={fieldRef}
        />
      </div>
      <MatchCount
        isOnline={online}
        search={search}
        shownSearch={shownSearch}
        state={state}
        isFiltering={filter !== shownFilter}
      />
      <MatchColumns search={shownSearch} state={state} />
      <ListBoundary
        hasFirstPage={hasFirstPage}
        resetKeys={[shownSearch, shownFilter]}
        skeleton={
          <MatchListShell id={listId} isBusy>
            <MatchSkeletonRows count={10} />
          </MatchListShell>
        }
        offline={(onTryAgain) => (
          <MatchesOffline
            id={listId}
            search={shownSearch}
            state={state}
            me={me}
            onTryAgain={onTryAgain}
            onClearSearch={clearSearch}
            onShowAll={showAll}
          />
        )}
        loadFailed={(onRetry) => (
          <MatchesLoadFailed
            id={listId}
            search={shownSearch}
            state={state}
            me={me}
            onRetry={onRetry}
            onClearSearch={clearSearch}
            onShowAll={showAll}
          />
        )}
      >
        <MatchList
          id={listId}
          search={shownSearch}
          state={state}
          me={me}
          isBusy={search !== shownSearch || filter !== shownFilter}
          onClearSearch={clearSearch}
          onShowAll={showAll}
        />
      </ListBoundary>
    </div>
  )
}
