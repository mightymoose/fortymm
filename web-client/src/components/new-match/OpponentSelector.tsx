import { OpponentField } from './OpponentSelector/OpponentField.tsx'
import { type Opponent } from './opponent.ts'
import { RecentOpponents } from './OpponentSelector/RecentOpponents.tsx'
import { SelectedOpponent } from './OpponentSelector/SelectedOpponent.tsx'

// Who you're playing: the same search of all players every time (OpponentField), with your recent
// opponents under it when you have any (RecentOpponents); once chosen, the opponent with Change,
// which clears it (onChange(null)) and brings both back. `player` is this device's player, never
// offered; `isReady` says whether it is known yet.
export function OpponentSelector({
  player,
  isReady,
  opponent,
  onChange,
}: {
  player: string | undefined
  isReady: boolean
  opponent: Opponent | null
  onChange: (opponent: Opponent | null) => void
}) {
  if (opponent) return <SelectedOpponent opponent={opponent} onChange={() => onChange(null)} />
  return (
    <>
      <OpponentField player={player} isReady={isReady} onChange={onChange} />
      <RecentOpponents player={player} isReady={isReady} onChange={onChange} />
    </>
  )
}
