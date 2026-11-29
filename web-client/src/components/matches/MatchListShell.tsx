import { type ReactNode, useId } from 'react'
import { GamesColumnLabel } from './GamesColumnLabel.tsx'

// The matches list, around its rows or the skeleton standing in for them: named by a heading,
// "All matches" by default, that only assistive technology sees unless `isTitleShown`, and
// aria-busy while rows are loading into it. With `hasColumns` the "Games" label is between the
// heading and the rows, for a list with no screen label over it (MatchColumns). `id` is
// for the search field that filters it.
export function MatchListShell({
  id,
  isBusy,
  title = 'All matches',
  isTitleShown = false,
  hasColumns = false,
  children,
}: {
  id: string
  isBusy: boolean
  title?: string
  isTitleShown?: boolean
  hasColumns?: boolean
  children: ReactNode
}) {
  const headingId = useId()
  return (
    <>
      <h2 className={isTitleShown ? 'match-list__title' : 'fm-sr'} id={headingId}>
        {title}
      </h2>
      {hasColumns && <GamesColumnLabel />}
      <ul
        className="match-list list-rows"
        id={id}
        aria-labelledby={headingId}
        aria-busy={isBusy || undefined}
      >
        {children}
      </ul>
    </>
  )
}
