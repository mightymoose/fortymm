import { Button } from '../../design-system/Button.tsx'
import type { MatchesState } from '../matches-query.ts'
import { noMatchesTitle } from './no-matches-title.ts'

// The matches list when the search or state filter keeps none (of those saved on this phone,
// `onThisPhone`, when they are all there is): it names them, says how to search, and offers to
// clear the search, or to show every match again.
export function MatchesNoResults({
  search,
  state,
  onClearSearch,
  onShowAll,
  onThisPhone,
}: {
  search: string
  state: MatchesState
  onThisPhone?: boolean
  onClearSearch: () => void
  onShowAll: () => void
}) {
  return (
    <div className="fm-empty">
      <b>{noMatchesTitle(search, state, onThisPhone)}</b>
      {search !== '' && <span>Search by part of a username, like “otter”.</span>}
      {search !== '' && (
        <Button variant="secondary" size="sm" onPress={onClearSearch}>
          Clear search
        </Button>
      )}
      {state !== 'all' && (
        <Button variant="secondary" size="sm" onPress={onShowAll}>
          Show all matches
        </Button>
      )}
    </div>
  )
}
