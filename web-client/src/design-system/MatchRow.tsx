import { type ReactNode } from 'react'
import { Button as AriaButton } from 'react-aria-components'
import { Icon } from './Icon.tsx'
import './MatchRow.css'

// The states a match row is drawn in so far: live (being scored: games and points, the server
// marked), final (scored: games only) and conflict (scheduled, needing an organizer's decision:
// names only).
export type MatchState = 'live' | 'final' | 'conflict'

// How a final row draws a side's result: won (bold, filled games box) and lost (quiet), once the
// result counts; pending, while it doesn't yet (outlined box); void, for a result that never
// counted (quiet, faint box).
export type SideOutcome = 'won' | 'lost' | 'pending' | 'void'

const outcomeClass: Record<SideOutcome, string> = { won: 'w', lost: 'l', pending: 'p', void: 'x' }

// One side of a match: a player, or a pair ("meera_p / lin.chen").
export interface MatchSide {
  // Tells the sides apart; never shown.
  key: string
  name: ReactNode
  club?: string
  // Live matches only.
  isServing?: boolean
  points?: number
  // Live and final matches; a final match with none has no score (it ended without one).
  games?: number
  // Final matches only.
  outcome?: SideOutcome
}

function pointsInGame(points: number) {
  return `${points} ${points === 1 ? 'point' : 'points'} in this game`
}

// A match row (fm-match): the two sides of a match, "versus" between them for assistive
// technology, and their games (and, while it is live, the points of the game in play, under
// "Games" and "Points" column labels). A final row's winning side is <strong>, as well as bold.
// `head` is the line above (a status, where and when); `note` a line below. With a `label`
// ("A vs B") it is an article by that name; without, it is part of something that names it,
// such as a list row's link. size="lg" is the larger row of a match's detail. With
// onGameScoresToggle it has a "Game scores" disclosure button; `children` is what it shows when
// expanded.
export function MatchRow({
  state,
  size,
  label,
  head,
  sides,
  note,
  isGameScoresExpanded = false,
  onGameScoresToggle,
  children,
}: {
  state: MatchState
  size?: 'lg'
  label?: string
  head?: ReactNode
  sides: [MatchSide, MatchSide]
  note?: ReactNode
  isGameScoresExpanded?: boolean
  onGameScoresToggle?: () => void
  children?: ReactNode
}) {
  const isLive = state === 'live'
  const Element = label === undefined ? 'div' : 'article'
  return (
    <Element
      className={size === 'lg' ? 'fm-match fm-match--lg' : 'fm-match'}
      data-state={state}
      aria-label={label}
    >
      {head && <div className="fm-match__head">{head}</div>}
      {isLive && (
        <div className="fm-match__p fm-match__cols" aria-hidden="true">
          <span></span>
          <span></span>
          <span>Games</span>
          <span>Points</span>
        </div>
      )}
      {sides.map((side, i) => (
        <SideRow key={side.key} side={side} state={state} isFirst={i === 0} />
      ))}
      {note && <p className="fm-match__note">{note}</p>}
      {onGameScoresToggle && (
        <AriaButton
          className="fm-match__toggle"
          aria-expanded={isGameScoresExpanded}
          onPress={onGameScoresToggle}
        >
          Game scores
          <Icon name="chevron-down" />
        </AriaButton>
      )}
      {isGameScoresExpanded && children}
    </Element>
  )
}

function SideRow({ side, state, isFirst }: { side: MatchSide; state: MatchState; isFirst: boolean }) {
  const isLive = state === 'live'
  const hasGames = isLive || (state === 'final' && side.games !== undefined)
  const className =
    state === 'final' && side.outcome ? `fm-match__p ${outcomeClass[side.outcome]}` : 'fm-match__p'
  return (
    <>
      {!isFirst && <span className="fm-sr">versus</span>}
      <div className={className}>
        <span className="fm-match__name">
          {side.outcome === 'won' && state === 'final' ? <strong>{side.name}</strong> : side.name}
          {side.club && <small>{side.club}</small>}
        </span>
        {hasGames && (
          <>
            <span>
              {side.isServing && (
                <span className="serve-marker" role="img" aria-label="Serving"></span>
              )}
            </span>
            <span className="fm-match__games">
              <span className="fm-sr">Games won: </span>
              {side.games ?? 0}
            </span>
          </>
        )}
        {isLive && (
          <span className="fm-match__pts" aria-label={pointsInGame(side.points ?? 0)}>
            {side.points ?? 0}
          </span>
        )}
      </div>
    </>
  )
}
