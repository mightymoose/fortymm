import { type ReactNode } from 'react'

// An item of a StaticMenu, as the board draws it: a button that does nothing, with an optional
// shortcut after its label (hint), red if it is destructive (isDanger), and drawn under the pointer
// if isHovered.
export function StaticMenuItem({
  hint,
  isDanger,
  isHovered,
  children,
}: {
  hint?: string
  isDanger?: boolean
  isHovered?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className={isDanger ? 'fm-menu__item fm-menu__item--danger' : 'fm-menu__item'}
      role="menuitem"
      style={isHovered ? { background: 'var(--bg-hover)' } : undefined}
    >
      {children}
      {hint !== undefined && <small>{hint}</small>}
    </button>
  )
}
