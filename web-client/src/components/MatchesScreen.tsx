import { useInfiniteQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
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
import { type MatchesChip, MatchStateChips } from './matches/MatchStateChips.tsx'
import './matches/matches.css'

// The state filter's chip as the query has it. Needs my signature is the matches waiting on this
// device's player, so with no player (no identity) there is no such filter.
function stateOf(chip: MatchesChip | undefined, me: string | undefined): MatchesState {
  if (chip === 'official') return 'official'
  if (chip === 'needs-my-signature' && me !== undefined) return { awaitingSignatureFrom: me }
  return 'all'
}

// The matches list, at /matches: every match the server can show, newest first, as the users list
// shows users (UsersScreen), with the matches saved on this phone that the server hasn't got among
// them: skeleton rows while the first page loads, an error with Retry if it fails, and offline
// with nothing loaded (ListBoundary), the matches on this phone alone. As on the users list, only
// the search field stays pinned to the top while the list scrolls under it (wide, the "Games"
// label too, under the field); the title, the state filter and the count scroll away (lists.css).
// The field's label is only its accessible name; its placeholder says what to type. Beside the
// title, New match, shown only where the bottom bar (which has its own) isn't (matches.css).
//
// The search is the address's `?q=` and the state filter's chip its `?state=`, so back and reload
// keep them; typing replaces the history entry, and a chip adds one. The list shows deferred
// copies of both, so the last rows stay on screen while new ones load. This device's player
// (whoamiQuery) says which matches need its signature. Offline the search looks only through the
// matches on this phone, and the chips are disabled: none of those is official or waiting on a
// signature, so only the server can filter by them.
export function MatchesScreen() {
  const online = useOnline()
  const queryClient = useQueryClient()
  useEffect(() => {
    const reread = () => queryClient.invalidateQueries({ queryKey: localMatchesQuery.queryKey })
    return subscribeLocalMatches(reread)
  }, [queryClient])
  const { q = '', state: chip } = useSearch({ from: '/_app/matches/' })
  const navigate = useNavigate({ from: '/matches/' })
  const whoami = useSuspenseQuery(whoamiQuery).data
  const me = whoami.ok ? whoami.identity.playerId : undefined
  const search = q.trim()
  const shownSearch = useDeferredValue(search)
  const shownChip = useDeferredValue(chip)
  const state = stateOf(shownChip, me)
  const listId = useId()
  const fieldRef = useRef<HTMLInputElement>(null)
  // Whether the first page has arrived (an empty list is a page too), read from the cache only;
  // the list below does the fetching. Offline replaces the list only before then.
  const hasFirstPage =
    useInfiniteQuery({ ...matchesQuery(shownSearch, state), enabled: false }).data !== undefined

  const setQ = (value: string) =>
    navigate({ search: (prev) => ({ ...prev, q: value === '' ? undefined : value }), replace: true })
  const setChip = (next: MatchesChip | undefined) =>
    navigate({ search: (prev) => ({ ...prev, state: next }) })
  const clearSearch = () => {
    setQ('')
    fieldRef.current?.focus()
  }
  return (
    <div className="list-screen">
      <div className="matches-head">
        <h1 className="list-screen__title">Matches</h1>
        <ButtonLink variant="primary" to="/matches/new">
          <Icon name="plus" />
          New match
        </ButtonLink>
      </div>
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
      <MatchStateChips
        chip={chip}
        me={me}
        onChange={setChip}
        isDisabled={!online}
        shownSearch={shownSearch}
        state={state}
      />
      <MatchCount
        isOnline={online}
        search={search}
        shownSearch={shownSearch}
        state={state}
        isFiltering={chip !== shownChip}
      />
      <MatchColumns search={shownSearch} state={state} />
      <ListBoundary
        hasFirstPage={hasFirstPage}
        resetKeys={[shownSearch, shownChip]}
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
            onShowAll={() => setChip(undefined)}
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
            onShowAll={() => setChip(undefined)}
          />
        )}
      >
        <MatchList
          id={listId}
          search={shownSearch}
          state={state}
          me={me}
          isBusy={search !== shownSearch || chip !== shownChip}
          onClearSearch={clearSearch}
          onShowAll={() => setChip(undefined)}
        />
      </ListBoundary>
    </div>
  )
}
