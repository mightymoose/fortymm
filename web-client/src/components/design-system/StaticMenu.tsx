import { type ReactNode } from 'react'

// A menu drawn open in place, for the showcase boards: the Menu's look (the kit's .fm-menu on an
// .fm-overlay) without its button, popover or keyboard handling. Its items are StaticMenuItems,
// with an <hr> before destructive ones. Not for app screens: use Menu.
export function StaticMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      className="fm-overlay fm-menu"
      role="menu"
      aria-label={label}
      style={{ alignSelf: 'flex-start' }}
    >
      {children}
    </div>
  )
}
