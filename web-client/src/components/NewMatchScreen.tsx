import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { Button } from '../design-system/Button.tsx'
import { ButtonLink } from '../design-system/ButtonLink.tsx'
import { Card } from '../design-system/Card.tsx'
import { whoamiQuery } from '../device/whoami-query.ts'
import { type BestOf } from '../lib/best-of.ts'
import { hex } from '../lib/hex.ts'
import { MatchLengthField } from './new-match/MatchLengthField.tsx'
import { OpponentSelector } from './new-match/OpponentSelector.tsx'
import { RatedField } from './new-match/RatedField.tsx'
import { YouField } from './new-match/YouField.tsx'
import { type Opponent } from './new-match/OpponentSelector/OpponentField/opponents-query.ts'
import './new-match/new-match.css'

// The new match screen, at /matches/new: one card, with no title of its own. You (this device's
// player, shown, not chosen); the opponent (OpponentSelector); the match format; and Rated, which
// can be switched on once there is an opponent and goes off again if the opponent is cleared. In
// the foot, at the right, Cancel and Start match, with or without an opponent.
export function NewMatchScreen() {
  const navigate = useNavigate()
  const me = useQuery(whoamiQuery)
  const identity = me.data?.ok ? me.data.identity : undefined
  const isReady = me.data !== undefined
  const [opponent, setOpponent] = useState<Opponent | null>(null)
  const [bestOf, setBestOf] = useState<BestOf>(5)
  const [rated, setRated] = useState(false)
  // A rated match is against someone: clearing the opponent switches Rated off.
  const chooseOpponent = (chosen: Opponent | null) => {
    setOpponent(chosen)
    if (chosen === null) setRated(false)
  }

  // PROTOTYPE. Matches can't be created yet, so Start match saves nothing (the opponent, format
  // and Rated go nowhere) and makes up a match id, random and the shape of a real one, to open
  // game 1's scoring page with.
  const startMatch = () => {
    const matchId = hex(crypto.getRandomValues(new Uint8Array(32)))
    void navigate({
      to: '/matches/$matchId/games/$gameNumber/scores/new',
      params: { matchId, gameNumber: '1' },
    })
  }

  return (
    <div className="new-match">
      <h1 className="new-match__title">New match</h1>
      <Card
        footer={
          <div className="new-match__actions">
            <ButtonLink variant="secondary" to="/matches">
              Cancel
            </ButtonLink>
            <Button variant="primary" onPress={startMatch}>
              Start match
            </Button>
          </div>
        }
      >
        <YouField username={identity?.username} />
        <OpponentSelector
          player={identity?.playerId}
          isReady={isReady}
          opponent={opponent}
          onChange={chooseOpponent}
        />
        <MatchLengthField bestOf={bestOf} onChange={setBestOf} />
        <RatedField rated={rated} hasOpponent={opponent !== null} onChange={setRated} />
      </Card>
    </div>
  )
}
