import { onlineManager, useQuery } from '@tanstack/react-query'
import { useDeferredValue, useState } from 'react'
import { ComboBox } from '../../../design-system/ComboBox.tsx'
import { useOnline } from '../../../lib/useOnline.ts'
import { type Opponent } from '../opponent.ts'
import { opponentsQuery } from './OpponentField/opponents-query.ts'
import { SearchFailed } from './OpponentField/SearchFailed.tsx'

// Search all players: the design system's combobox, searching this page's own endpoint, which
// never lists this device's player (`player`). Everything about a search shows in its dropdown:
// the players found, or a line saying it is searching, found nobody, has more than it shows, or
// failed (with Try again, which repeats it). A × empties the field. The same field every time the
// page opens.
export function OpponentField({
  player,
  isReady,
  onChange,
}: {
  player: string | undefined
  isReady: boolean
  onChange: (opponent: Opponent | null) => void
}) {
  const online = useOnline()
  const [input, setInput] = useState('')
  const search = useDeferredValue(input.trim())
  const query = useQuery({ ...opponentsQuery(search, player), enabled: isReady && search !== '' })
  const typed = input.trim()
  // Offline, a search waits for the connection rather than failing: say it failed all the same.
  const failed = (query.isError || !online) && !query.isFetching
  const opponents =
    typed === '' || search === '' || failed ? [] : (query.data?.opponents ?? [])

  // Offline, try anyway (as the lists' Try again does): the request says whether it's back.
  const tryAgain = () => {
    if (!online) onlineManager.setOnline(true)
    void query.refetch()
  }

  let listMessage
  if (typed === '') listMessage = undefined
  else if (failed) listMessage = <SearchFailed onTryAgain={tryAgain} />
  else if (search === '' || query.data === undefined) listMessage = 'Searching…'
  else if (opponents.length === 0 && !query.isPlaceholderData)
    listMessage = `No players called “${search}”. People show up here after they’ve opened fortymm once.`
  else if (query.data.more) listMessage = 'Keep typing to narrow it down.'

  return (
    <ComboBox
      label="Opponent"
      placeholder="Search by username"
      items={opponents.map(({ id, username }) => ({ id, name: username }))}
      onInputChange={setInput}
      onSelectionChange={(id) => onChange(opponents.find((o) => o.id === id) ?? null)}
      listMessage={listMessage}
      isClearable
    />
  )
}
