import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { OpponentField } from './OpponentSelector/OpponentField.tsx'
import { type Opponent } from './OpponentSelector/OpponentField/opponents-query.ts'
import { recentOpponentsQuery } from './OpponentSelector/recent-opponents-query.ts'
import { RecentOpponentField } from './OpponentSelector/RecentOpponentField.tsx'
import { SelectedOpponent } from './OpponentSelector/SelectedOpponent.tsx'

// Who you're playing: your recent opponents, or a search of all players, straight away when you
// have no recent ones; once chosen, the opponent with Change, which clears it (onChange(null)) and
// goes back to the recent ones. `player` is this device's player, never offered; `isReady` says
// whether it is known yet.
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
  const recent = useQuery({ ...recentOpponentsQuery(player), enabled: isReady })
  const [isSearching, setIsSearching] = useState(false)
  const hasNoRecent = recent.data?.length === 0

  if (opponent) {
    return (
      <SelectedOpponent
        opponent={opponent}
        onChange={() => {
          onChange(null)
          setIsSearching(false)
        }}
      />
    )
  }
  if (isSearching || hasNoRecent) {
    return (
      <OpponentField
        player={player}
        isReady={isReady}
        onChange={onChange}
        onBack={hasNoRecent ? undefined : () => setIsSearching(false)}
      />
    )
  }
  return (
    <RecentOpponentField
      player={player}
      isReady={isReady}
      onChange={onChange}
      onSearch={() => setIsSearching(true)}
    />
  )
}
