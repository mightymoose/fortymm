import { type ReactNode, useId } from 'react'

// The users list, around its rows or the skeleton standing in for them: named "All users" by a
// heading only assistive technology sees, and aria-busy while rows are loading into it. Its column
// labels are in the screen's header (UserColumns). `id` is for the search field that filters it.
export function UserListShell({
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
        All users
      </h2>
      <ul
        className="user-list list-rows"
        id={id}
        aria-labelledby={headingId}
        aria-busy={isBusy || undefined}
      >
        {children}
      </ul>
    </>
  )
}
