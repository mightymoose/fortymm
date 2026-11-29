import { useSuspenseQuery } from '@tanstack/react-query'
import { ListLoadFailed } from '../lists/ListLoadFailed.tsx'
import { localMatchesQuery } from '../local-matches-query.ts'
import type { MatchesState } from '../matches-query.ts'
import { MatchesNoResults } from './MatchesNoResults.tsx'
import { MatchListRow } from './MatchListRow.tsx'
import { MatchListShell } from './MatchListShell.tsx'
import { phoneMatchesKept } from './shown-matches.ts'

// The matches list when the server's first page failed: the error with Retry, then the matches
// saved on this phone that `search` and `state` keep, under their own heading. With none saved,
// the error alone.
export function MatchesLoadFailed({
  id,
  search,
  state,
  me,
  onRetry,
  onClearSearch,
  onShowAll,
}: {
  id: string
  search: string
  state: MatchesState
  me: string | undefined
  onRetry: () => void
  onClearSearch: () => void
  onShowAll: () => void
}) {
  const saved = useSuspenseQuery(localMatchesQuery).data
  if (saved.length === 0) return <ListLoadFailed title="Couldn’t load matches" onRetry={onRetry} />

  const matches = phoneMatchesKept(saved, search, state)
  return (
    <>
      <ListLoadFailed title="Couldn’t load matches from the server" onRetry={onRetry}>
        Something went wrong on our side. Matches saved on this phone are below.
      </ListLoadFailed>
      {matches.length === 0 ? (
        <MatchesNoResults
          search={search}
          state={state}
          onThisPhone
          onClearSearch={onClearSearch}
          onShowAll={onShowAll}
        />
      ) : (
        <MatchListShell id={id} isBusy={false} title="On this phone" isTitleShown hasColumns>
          {matches.map((match) => (
            <MatchListRow key={match.id} match={match} search={search} me={me} />
          ))}
        </MatchListShell>
      )}
    </>
  )
}
