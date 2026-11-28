import { type ReactNode, useId } from 'react'

// The users list, around its rows or the skeleton standing in for them: named "All users" by a
// heading only assistive technology sees, and aria-busy while rows are loading into it. Its column
// labels are in the screen's header (UserColumns).
export function UserListShell({ isBusy, children }: { isBusy: boolean; children: ReactNode }) {
  const headingId = useId()
  return (
    <>
      <h2 className="fm-sr" id={headingId}>
        All users
      </h2>
      <ul className="user-list" aria-labelledby={headingId} aria-busy={isBusy || undefined}>
        {children}
      </ul>
    </>
  )
}
