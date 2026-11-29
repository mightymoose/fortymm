import { Link } from '@tanstack/react-router'
import { Fragment } from 'react'
import { Icon } from '../../design-system/Icon.tsx'
import { MatchRow, type MatchSide, type SideOutcome } from '../../design-system/MatchRow.tsx'
import { usePlayedAt } from '../../lib/recency.ts'
import { Username } from '../lists/Username.tsx'
import type { Match } from '../matches-query.ts'
import { matchNote } from './match-note.ts'
import { MatchStatusLabel } from './MatchStatusLabel.tsx'

// How each side's result is drawn: only an official result (corrected or not) has a winner;
// one not counted yet, or not on the server yet, is pending, one never applied void, and a
// closed match has none.
function outcomesOf({ status, sides: [a, b] }: Match): [SideOutcome?, SideOutcome?] {
  switch (status.kind) {
    case 'official':
      return (a.gamesWon ?? 0) > (b.gamesWon ?? 0) ? ['won', 'lost'] : ['lost', 'won']
    case 'scoring':
    case 'awaitingSignature':
    case 'onThisPhone':
      return ['pending', 'pending']
    case 'notApplied':
      return ['void', 'void']
    case 'closed':
      return []
  }
}

// One match in the matches list, the whole row one link to it: the kit's match row, its head
// line saying where its result is (MatchStatusLabel), how many games it was and whether rated, and
// when it was played; its two sides, a pair's players joined by " / ", with the part of each
// username the list's `search` matched marked (and a provisional one said to be, Username);
// their games won; and a note for a corrected, not applied or closed result. A match saved on this
// phone has dashed games boxes, the system's cue for unconfirmed. `me` is this device's player
// id, if it has one.
export function MatchListRow({
  match,
  search,
  me,
}: {
  match: Match
  search: string
  me: string | undefined
}) {
  const playedAt = usePlayedAt()
  const outcomes = outcomesOf(match)
  const sideOf = (i: 0 | 1): MatchSide => {
    const side = match.sides[i]
    return {
      key: side.players.map((player) => player.id).join(' '),
      name: side.players.map((player, j) => (
        <Fragment key={player.id}>
          {j > 0 && ' / '}
          <Username
            username={player.username}
            isProvisional={player.provisional}
            search={search}
          />
        </Fragment>
      )),
      games: match.status.kind === 'closed' ? undefined : (side.gamesWon ?? 0),
      outcome: outcomes[i],
    }
  }
  const sides: [MatchSide, MatchSide] = [sideOf(0), sideOf(1)]
  return (
    <li>
      <Link
        className="match-row"
        to="/matches/$matchId"
        params={{ matchId: match.id }}
        data-origin={match.status.kind === 'onThisPhone' ? 'phone' : undefined}
      >
        <MatchRow
          state="final"
          head={
            <>
              <MatchStatusLabel status={match.status} me={me} />{' '}
              <span>
                Best of {match.bestOf} · {match.rated ? 'Rated' : 'Unrated'}
              </span>{' '}
              <time dateTime={match.playedAt}>{playedAt(new Date(match.playedAt))}</time>
            </>
          }
          sides={sides}
          note={matchNote(match.status)}
        />
        <span className="match-row__chevron">
          <Icon name="chevron-right" />
        </span>
      </Link>
    </li>
  )
}
