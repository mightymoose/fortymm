import { type ReactNode } from 'react'

// The recent opponents' label, and under it `children`: the cards, their placeholders, or why
// they aren't there.
export function RecentOpponentsShell({ children }: { children: ReactNode }) {
  return (
    <div className="fm-field">
      <span className="fm-label">Recent opponents</span>
      {children}
    </div>
  )
}
