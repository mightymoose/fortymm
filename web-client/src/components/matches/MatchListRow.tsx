import { Link } from '@tanstack/react-router'
import { Fragment } from 'react'
import { Icon } from '../../design-system/Icon.tsx'
import { MatchRow, type MatchSide, type SideOutcome } from '../../design-system/MatchRow.tsx'
import { usePlayedAt } from '../../lib/recency.ts'
import { Highlight } from '../lists/Highlight.tsx'
import type { Match } from '../matches-query.ts'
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

// What a side with no players shows: an opponent nobody names.
const unnamedOpponent = 'Unnamed opponent'

// One match in the matches list, the whole row one link to it: the kit's match row, its head
// line as the Match board draws one, the status (MatchStatusLabel) then one meta span, how many
// games it was, whether rated and when it was played; its two sides, a pair's players one per
// line, so a pair never wraps part way through a name (one too long for its line still wraps
// anywhere), and read out as "a and b", with the part
// of each username the list's `search` matched marked (Highlight); their
// games won; and a note for a corrected, not applied or closed result. A side with no players
// says "Unnamed opponent". A provisional username is shown as it is: the status already says a
// match saved on this phone isn't sent yet. `me` is this device's player, so the status can say
// when the match waits on its signature.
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
      name:
        side.players.length === 0
          ? unnamedOpponent
          : side.players.map((player, j) => (
              <Fragment key={player.id}>
                {j > 0 && (
                  <>
                    {' '}
                    <span className="fm-sr">and</span> <br />
                  </>
                )}
                <Highlight text={player.username} search={search} />
              </Fragment>
            )),
      games: match.status.kind === 'closed' ? undefined : (side.gamesWon ?? 0),
      outcome: outcomes[i],
    }
  }
  const sides: [MatchSide, MatchSide] = [sideOf(0), sideOf(1)]
  const isDoubles = match.sides.some((side) => side.players.length > 1)
  return (
    <li>
      <Link
        className={isDoubles ? 'match-row match-row--doubles list-row' : 'match-row list-row'}
        to="/matches/$matchId"
        params={{ matchId: match.id }}
      >
        <MatchRow
          state="final"
          head={
            <>
              <MatchStatusLabel match={match} me={me} />{' '}
              <span>
                Best of {match.bestOf} · {match.rated ? 'Rated' : 'Unrated'} ·{' '}
                <time dateTime={match.playedAt}>{playedAt(new Date(match.playedAt))}</time>
              </span>
            </>
          }
          sides={sides}
        />
        <span className="match-row__chevron">
          <Icon name="chevron-right" />
        </span>
      </Link>
    </li>
  )
}
