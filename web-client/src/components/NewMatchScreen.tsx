import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { Alert } from '../design-system/Alert.tsx'
import { Button } from '../design-system/Button.tsx'
import { ButtonLink } from '../design-system/ButtonLink.tsx'
import { Card } from '../design-system/Card.tsx'
import { whoamiQuery } from '../device/whoami-query.ts'
import { type BestOf } from './new-match/best-of.ts'
import { MatchLengthField } from './new-match/MatchLengthField.tsx'
import { OpponentSelector } from './new-match/OpponentSelector.tsx'
import { RatedField } from './new-match/RatedField.tsx'
import { type Opponent } from './new-match/opponent.ts'
import { startMatch as saveMatch } from './new-match/start-match.ts'
import './new-match/new-match.css'

// The new match screen, at /matches/new: one card, with no title of its own. The opponent
// (OpponentSelector); the match format; and Rated, which can be switched on once there is an
// opponent and goes off again if the opponent is cleared. In the foot, at the right, Cancel and
// Start match, with or without an opponent, which saves the match on this device and opens game
// 1's scoring page; the sync sends the match when it can. While it saves, Start match is busy, so
// a second press can't save a second match. If it can't be saved, an alert says so, with Try
// again.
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

  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  // Set at once on a press, before React draws Start match busy, so a second press in between
  // saves nothing.
  const savingNow = useRef(false)
  const startMatch = async () => {
    if (savingNow.current) return
    savingNow.current = true
    setSaving(true)
    setFailed(false)
    const started = await saveMatch({ opponent: opponent?.id ?? null, bestOf, rated })
    if (!started.ok) {
      savingNow.current = false
      setSaving(false)
      setFailed(true)
      return
    }
    // Saved: Start match stays busy until game 1's page replaces this one.
    void navigate({
      to: '/matches/$matchId/games/$gameNumber/scores/edit',
      params: { matchId: started.matchId, gameNumber: '1' },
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
            <Button variant="primary" isPending={saving} onPress={() => void startMatch()}>
              Start match
            </Button>
          </div>
        }
      >
        <OpponentSelector
          player={identity?.playerId}
          isReady={isReady}
          opponent={opponent}
          onChange={chooseOpponent}
        />
        <MatchLengthField bestOf={bestOf} onChange={setBestOf} />
        <RatedField rated={rated} hasOpponent={opponent !== null} onChange={setRated} />
        {failed && (
          <Alert
            tone="error"
            title="This match couldn’t be saved on this device."
            actions={
              <Button variant="secondary" size="sm" onPress={() => void startMatch()}>
                Try again
              </Button>
            }
          />
        )}
      </Card>
    </div>
  )
}
