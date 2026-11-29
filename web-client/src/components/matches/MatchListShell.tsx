import { type ReactNode, useId } from 'react'

// The matches list, around its rows or the skeleton standing in for them: named "All matches" by
// a heading only assistive technology sees, and aria-busy while rows are loading into it. Its
// column label is in the screen's header (MatchColumns). `id` is for the search field that
// filters it.
export function MatchListShell({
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
        All matches
      </h2>
      <ul className="match-list" id={id} aria-labelledby={headingId} aria-busy={isBusy || undefined}>
        {children}
      </ul>
    </>
  )
}
