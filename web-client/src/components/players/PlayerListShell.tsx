import { type ReactNode, useId } from 'react'

// The players list, around its rows or the skeleton standing in for them: named "All players" by a
// heading only assistive technology sees, and aria-busy while rows are loading into it. Its column
// labels are in the screen's header (PlayerColumns). `id` is for the search field that filters it.
export function PlayerListShell({
  id,
  isBusy,
  children,
}: {
  id: string
  isBusy: boolean
  children: ReactNode
}) {
  const headingId = useId()
  return (
    <>
      <h2 className="fm-sr" id={headingId}>
        All players
      </h2>
      <ul
        className="player-list list-rows"
        id={id}
        aria-labelledby={headingId}
        aria-busy={isBusy || undefined}
      >
        {children}
      </ul>
    </>
  )
}
