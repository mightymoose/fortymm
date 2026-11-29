import { useSuspenseQuery } from '@tanstack/react-query'
import { Button } from '../../design-system/Button.tsx'
import { Icon } from '../../design-system/Icon.tsx'
import { Notice } from '../../design-system/Notice.tsx'
import { useOnline } from '../../lib/useOnline.ts'
import { EndOfList } from '../lists/EndOfList.tsx'
import { ListOffline } from '../lists/ListOffline.tsx'
import { localMatchesQuery } from '../local-matches-query.ts'
import type { MatchesState } from '../matches-query.ts'
import { MatchesNoResults } from './MatchesNoResults.tsx'
import { MatchListRow } from './MatchListRow.tsx'
import { MatchListShell } from './MatchListShell.tsx'
import { phoneMatchesKept } from './shown-matches.ts'

// The matches list while the device is offline with none of the server's loaded: the matches
// saved on this phone that `search` and `state` keep, under a notice that the rest load once it is
// back, and the end of them. With none saved there is nothing to show, so it says that instead.
// When the device thinks it is online but the request got no response, there is a Try again
// too: once it really is back online the rest loads by itself, but a request that failed doesn't.
export function MatchesOffline({
  id,
  search,
  state,
  me,
  onTryAgain,
  onClearSearch,
  onShowAll,
}: {
  id: string
  search: string
  state: MatchesState
  me: string | undefined
  onTryAgain: () => void
  onClearSearch: () => void
  onShowAll: () => void
}) {
  const online = useOnline()
  const saved = useSuspenseQuery(localMatchesQuery).data
  if (saved.length === 0) {
    return (
      <ListOffline onTryAgain={onTryAgain}>
        Matches load from the server, so there’s nothing to show until this device is back online.
      </ListOffline>
    )
  }

  const matches = phoneMatchesKept(saved, search, state)
  return (
    <>
      <Notice icon="wifi-off">
        <b>You’re offline.</b> These are the matches saved on this phone. The rest will load when
        you’re back online.
      </Notice>
      {matches.length === 0 ? (
        <MatchesNoResults
          search={search}
          state={state}
          onThisPhone
          onClearSearch={onClearSearch}
          onShowAll={onShowAll}
        />
      ) : (
        <>
          <MatchListShell id={id} isBusy={false} title="Matches on this phone" hasColumns>
            {matches.map((match) => (
              <MatchListRow key={match.id} match={match} search={search} me={me} />
            ))}
          </MatchListShell>
          <div className="list-end">
            <EndOfList>End of matches on this phone</EndOfList>
            <p className="fm-help">The rest will load when you’re back online.</p>
            {online && (
              <Button variant="secondary" size="sm" onPress={onTryAgain}>
                <Icon name="rotate-cw" />
                Try again
              </Button>
            )}
          </div>
        </>
      )}
    </>
  )
}
