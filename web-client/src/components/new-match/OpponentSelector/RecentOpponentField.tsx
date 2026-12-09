import { useQuery } from '@tanstack/react-query'
import { Avatar } from '../../../design-system/Avatar.tsx'
import { Button } from '../../../design-system/Button.tsx'
import { initialsOf } from '../../../lib/initials.ts'
import { type Opponent } from './OpponentField/opponents-query.ts'
import { recentOpponentsLimit, recentOpponentsQuery } from './recent-opponents-query.ts'

// The opponent, picked from a panel of the four people you played most recently, one card each
// (as fortymm-real's match setup had it), or "Search all players" for anyone else. It asks for them
// once `isReady` says whether this device has a player (`player`).
export function RecentOpponentField({
  player,
  isReady,
  onChange,
  onSearch,
}: {
  player: string | undefined
  isReady: boolean
  onChange: (opponent: Opponent) => void
  onSearch: () => void
}) {
  const query = useQuery({ ...recentOpponentsQuery(player), enabled: isReady })
  const recent = query.data ?? []
  return (
    <div className="fm-field">
      <div className="new-match__label-row">
        <span className="fm-label" id="recent-opponents">
          Recent opponents
        </span>
        <Button variant="secondary" size="sm" onPress={onSearch}>
          Search all players
        </Button>
      </div>
      {query.isPending ? (
        <div className="new-match__recent" role="status" aria-label="Loading recent opponents">
          {Array.from({ length: recentOpponentsLimit }, (_, i) => (
            <div key={i} className="new-match__recent-card fm-skeleton" aria-hidden="true" />
          ))}
        </div>
      ) : (
        <div className="new-match__recent" role="group" aria-labelledby="recent-opponents">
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
      )}
    </div>
  )
}
