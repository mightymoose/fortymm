import { type ReactNode } from 'react'

// A tooltip drawn in place, for the showcase boards: the tooltip's look without its trigger,
// positioning or timing. maxWidth, in px, narrows it where the board does. Not for app screens.
export function StaticTooltip({ maxWidth, children }: { maxWidth?: number; children: ReactNode }) {
  return (
    <span
      className="fm-tooltip fm-tooltip--static"
      style={maxWidth === undefined ? undefined : { maxWidth }}
    >
      {children}
    </span>
  )
}
