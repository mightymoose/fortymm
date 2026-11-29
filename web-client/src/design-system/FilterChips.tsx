import { type ReactNode, useState } from 'react'
import { ToggleButton, ToggleButtonGroup } from 'react-aria-components'
import { type Option } from './Option.ts'

// The key of the chip that stands for no filter. Not an option id: those come from callers.
const all = '\u0000all'

// A chip's option. `badge` is a number after its label, such as how many it would show.
export interface FilterChipOption extends Option {
  badge?: ReactNode
}

// Narrow a list (fm-chips): several options can be on together, or, `isExclusive`, one at a time
// (switching one on switches the others off). The first chip (allLabel, e.g. "All events") clears
// them, and switches back on when none are left. React Aria's multiple-selection
// ToggleButtonGroup: a toolbar of buttons that are pressed or not, either way. `selectedIds`
// makes the caller the owner of which are on; otherwise the chips keep it, from
// `defaultSelectedIds`. `isDisabled` turns them all off for input, keeping which are on.
export function FilterChips({
  'aria-label': ariaLabel,
  allLabel,
  options,
  isExclusive = false,
  isDisabled,
  selectedIds,
  defaultSelectedIds = [],
  onChange,
}: {
  'aria-label': string
  allLabel: string
  options: readonly FilterChipOption[]
  isExclusive?: boolean
  isDisabled?: boolean
  selectedIds?: readonly string[]
  defaultSelectedIds?: readonly string[]
  onChange?: (ids: string[]) => void
}) {
  const [ownSelected, setOwnSelected] = useState<readonly string[]>(defaultSelectedIds)
  const selected = selectedIds ?? ownSelected
  return (
    <ToggleButtonGroup
      className="fm-chips"
      aria-label={ariaLabel}
      selectionMode="multiple"
      isDisabled={isDisabled}
      selectedKeys={selected.length ? selected : [all]}
      onSelectionChange={(keys) => {
        const on = [...keys].map(String).filter((k) => k !== all)
        const ids =
          keys.has(all) && selected.length
            ? []
            : isExclusive
              ? on.filter((id) => !selected.includes(id))
              : on
        // Keep the options' order, whatever order they were switched on in.
        const next = options.map((o) => o.id).filter((id) => ids.includes(id))
        setOwnSelected(next)
        onChange?.(next)
      }}
    >
      <ToggleButton id={all} className="fm-chip">
        {allLabel}
      </ToggleButton>
      {options.map((option) => (
        <ToggleButton key={option.id} id={option.id} className="fm-chip">
          {option.label}
          {option.badge !== undefined && <> {option.badge}</>}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  )
}
