import { useQueryClient } from '@tanstack/react-query'
import { ListBoundary } from '../../lists/ListBoundary.tsx'
import { ListLoadFailed } from '../../lists/ListLoadFailed.tsx'
import { type Opponent } from '../opponent.ts'
import { recentOpponentsQuery } from './RecentOpponents/recent-opponents-query.ts'
import { RecentOpponentCards } from './RecentOpponents/RecentOpponentCards.tsx'
import { RecentOpponentsShell } from './RecentOpponents/RecentOpponentsShell.tsx'
import { RecentOpponentsSkeleton } from './RecentOpponents/RecentOpponentsSkeleton.tsx'

// Your recent opponents, under their label, as the lists load theirs (ListBoundary): placeholder
// cards until they're in (and until `isReady` says whether this device has a player, `player`);
// if they can't be loaded, for whatever reason, the lists' alert with Retry. The search above
// works whatever happens here.
export function RecentOpponents({
  player,
  isReady,
  onChange,
}: {
  player: string | undefined
  isReady: boolean
  onChange: (opponent: Opponent | null) => void
}) {
  const queryClient = useQueryClient()
  const skeleton = (
    <RecentOpponentsShell>
      <RecentOpponentsSkeleton />
    </RecentOpponentsShell>
  )
  // Failed or offline alike: the lists' alert under the label, its title alone, and Retry.
  const failed = (onRetry: () => void) => (
    <RecentOpponentsShell>
      <ListLoadFailed title="Couldn’t load recent opponents" onRetry={onRetry}>
        {null}
      </ListLoadFailed>
    </RecentOpponentsShell>
  )
  if (!isReady) return skeleton
  const hasFirstPage = queryClient.getQueryData(recentOpponentsQuery(player).queryKey) !== undefined
  return (
    <ListBoundary
      hasFirstPage={hasFirstPage}
      resetKeys={[player]}
      skeleton={skeleton}
      offline={failed}
      loadFailed={failed}
    >
      <RecentOpponentCards player={player} onChange={onChange} />
    </ListBoundary>
  )
}
