import { useQuery } from '@tanstack/react-query'
import { useDeferredValue, useState } from 'react'
import { ComboBox } from '../../../design-system/ComboBox.tsx'
import { Icon } from '../../../design-system/Icon.tsx'
import { isNetworkError } from '../../../lib/network-error.ts'
import { useOnline } from '../../../lib/useOnline.ts'
import { ListLoadFailed } from '../../lists/ListLoadFailed.tsx'
import { ListOffline } from '../../lists/ListOffline.tsx'
import { opponentsQuery, type Opponent } from './OpponentField/opponents-query.ts'

// Search all players: the design system's combobox, searching this page's own endpoint, which
// never lists this device's player (`player`). The list's own lines say when it is searching,
// when nobody matches, and when there are more than it shows; offline or failed, an alert under
// the field says so instead. `onBack`, if given, goes back to the recent opponents:
// a breadcrumb-styled link on the field's label line, at the right. With it, the field takes the
// focus as it appears.
export function OpponentField({
  player,
  isReady,
  onChange,
  onBack,
}: {
  player: string | undefined
  isReady: boolean
  onChange: (opponent: Opponent | null) => void
  onBack?: () => void
}) {
  const online = useOnline()
  const [input, setInput] = useState('')
  const search = useDeferredValue(input.trim())
  const query = useQuery({ ...opponentsQuery(search, player), enabled: isReady && search !== '' })
  const typed = input.trim()
  const opponents = typed === '' || search === '' ? [] : (query.data?.opponents ?? [])
  const offline = !online || (query.isError && isNetworkError(query.error))

  let listMessage: string | undefined
  if (typed === '' || query.isError) listMessage = undefined
  else if (search === '' || query.data === undefined) listMessage = 'Searching…'
  else if (opponents.length === 0 && !query.isPlaceholderData)
    listMessage = `No players called “${search}”. People show up here after they’ve opened fortymm once.`
  else if (query.data.more) listMessage = 'Keep typing to narrow it down.'

  return (
    <div className="new-match__opponent">
      {onBack && (
        <button type="button" className="new-match__back" onClick={onBack}>
          <Icon name="chevron-left" size="sm" />
          Back to recent opponents
        </button>
      )}
      <ComboBox
        label="Opponent"
        placeholder="Search by username"
        items={opponents.map(({ id, username }) => ({ id, name: username }))}
        onInputChange={setInput}
        onSelectionChange={(id) => onChange(opponents.find((o) => o.id === id) ?? null)}
        listMessage={listMessage}
        // Someone who pressed "Search all players" (the one way here with a way back) can type
        // straight away; a page that opens on the search leaves focus where the page puts it.
        autoFocus={onBack !== undefined}
      />
      {offline ? (
        <ListOffline onTryAgain={() => void query.refetch()}>
          Finding who you’re playing needs a connection.
        </ListOffline>
      ) : (
        query.isError && (
          <ListLoadFailed title="Couldn’t search for players" onRetry={() => void query.refetch()} />
        )
      )}
    </div>
  )
}
