import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { FilterChips, type FilterChipOption } from '../../design-system/FilterChips.tsx'
import { useCount } from '../../lib/useCount.ts'
import { awaitingSignatureCountQuery, type MatchesState, matchesQuery } from '../matches-query.ts'

// A chip of the state filter, as the address has it (`?state=`).
export type MatchesChip = 'needs-my-signature' | 'official'

// The matches list's state filter: All, Needs my signature (with how many wait on this device's
// player, `me`; there is no such chip without one) and Official, one at a time. `chip` is the
// one on, from the address; `onChange` asks for another. Hidden while the list is empty (none on
// the server: `shownSearch` and `state` are what the list is showing), and disabled offline,
// since it filters on the server.
export function MatchStateChips({
  chip,
  me,
  onChange,
  isDisabled,
  shownSearch,
  state,
}: {
  chip: MatchesChip | undefined
  me: string | undefined
  onChange: (chip: MatchesChip | undefined) => void
  isDisabled: boolean
  shownSearch: string
  state: MatchesState
}) {
  const { data } = useInfiniteQuery(matchesQuery(shownSearch, state))
  const awaiting = useQuery({
    ...awaitingSignatureCountQuery(me ?? ''),
    enabled: me !== undefined,
  })
  const { format } = useCount({ one: 'match', other: 'matches' })
  const isEmpty =
    data !== undefined && data.pages[0].total === 0 && shownSearch === '' && state === 'all'
  if (isEmpty) return null

  const options: (FilterChipOption & { id: MatchesChip })[] = [
    ...(me === undefined
      ? []
      : [
          {
            id: 'needs-my-signature' as const,
            label: 'Needs my signature',
            badge:
              awaiting.data === undefined ? undefined : (
                <span className="num">{format(awaiting.data)}</span>
              ),
          },
        ]),
    { id: 'official', label: 'Official' },
  ]
  const selected = options.filter((option) => option.id === chip).map((option) => option.id)
  return (
    <FilterChips
      aria-label="Show matches"
      allLabel="All"
      options={options}
      isExclusive
      isDisabled={isDisabled}
      selectedIds={selected}
      onChange={(ids) => onChange(options.find((option) => ids.includes(option.id))?.id)}
    />
  )
}
