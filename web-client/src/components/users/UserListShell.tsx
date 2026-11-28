import { type ReactNode, useId } from 'react'
import { UserColumns } from './UserColumns.tsx'

// The users list, around its rows or the skeleton standing in for them: named "All users" by a
// heading only assistive technology sees, with the column labels above it, and aria-busy while
// rows are loading into it.
export function UserListShell({ isBusy, children }: { isBusy: boolean; children: ReactNode }) {
  const headingId = useId()
  return (
    <>
      <h2 className="fm-sr" id={headingId}>
        All users
      </h2>
      <UserColumns />
      <ul className="user-list" aria-labelledby={headingId} aria-busy={isBusy || undefined}>
        {children}
      </ul>
    </>
  )
}
