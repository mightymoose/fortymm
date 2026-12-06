import { Link } from '@tanstack/react-router'
import { Icon } from '../../design-system/Icon.tsx'
import { useRecency } from '../../lib/recency.ts'
import { useCount } from '../../lib/useCount.ts'
import { Highlight } from '../lists/Highlight.tsx'
import type { Player } from '../players-query.ts'

// One player in the players list, the whole row one link to them: their username in full (a long
// one wraps anywhere), how many matches they've played (0 is a count like any other) and when
// they last did (wide only, a dash if never). On phones the details are a second line; wide, they
// are columns (PlayerColumns names them, but only on screen, hidden from assistive technology),
// so the words the columns stand for ("matches", "Last played") are still read out
// (players.css). The spaces between the parts are for the link's name; a flex or grid container
// doesn't draw them. The part of the username the list's `search` matched is marked.
export function PlayerRow({ player, search }: { player: Player; search: string }) {
  const recency = useRecency()
  const matches = useCount({ one: 'match', other: 'matches' })
  return (
    <li>
      <Link
        className="player-row list-row"
        to="/players/$playerId"
        params={{ playerId: player.id }}
      >
        <span className="player-row__main">
          <span className="player-row__name">
            <Highlight text={player.username} search={search} />
          </span>{' '}
          <span className="player-row__meta">
            <span className="player-row__matches">
              <span className="num">{matches.format(player.matchCount)}</span>{' '}
              <span className="player-row__narrow">{matches.noun(player.matchCount)}</span>
            </span>{' '}
            {player.lastPlayedAt === null ? (
              <span className="player-row__played player-row__played--none player-row__wide">
                <span aria-hidden="true">—</span> <span className="fm-sr">Not played yet</span>
              </span>
            ) : (
              <span className="player-row__played">
                <span className="player-row__narrow">Last played</span>{' '}
                <time dateTime={player.lastPlayedAt}>{recency(new Date(player.lastPlayedAt))}</time>
              </span>
            )}
          </span>
        </span>
        <span className="player-row__chevron">
          <Icon name="chevron-right" />
        </span>
      </Link>
    </li>
  )
}
