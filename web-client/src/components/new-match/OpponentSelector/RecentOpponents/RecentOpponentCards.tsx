import { useSuspenseQuery } from '@tanstack/react-query'
import { Avatar } from '../../../../design-system/Avatar.tsx'
import { initialsOf } from '../../../../lib/initials.ts'
import { type Opponent } from '../../opponent.ts'
import { recentOpponentsQuery } from './recent-opponents-query.ts'
import { RecentOpponentsShell } from './RecentOpponentsShell.tsx'

// The recent opponents, one card each (as fortymm-real's match setup had it): as many as there
// are, up to four. Suspends until they're in. With none, nothing at all: the search above is
// the way to find someone.
export function RecentOpponentCards({
  player,
  onChange,
}: {
  player: string | undefined
  onChange: (opponent: Opponent | null) => void
}) {
  const { data: recent } = useSuspenseQuery(recentOpponentsQuery(player))
  if (recent.length === 0) return null
  return (
    <RecentOpponentsShell>
      <div className="new-match__recent" role="group" aria-label="Recent opponents">
        {recent.map((opponent) => (
          <button
            key={opponent.id}
            type="button"
            className="new-match__recent-card"
            aria-label={opponent.username}
            onClick={() => onChange(opponent)}
          >
            <Avatar initials={initialsOf(opponent.username)} name={opponent.username} />
            <span aria-hidden="true">{opponent.username}</span>
          </button>
        ))}
      </div>
    </RecentOpponentsShell>
  )
}
