import { Button } from '../../design-system/Button.tsx'
import type { MatchesState } from '../matches-query.ts'
import { noMatchesTitle } from './no-matches-title.ts'

// The matches list when the search or filter keeps none (of those saved on this phone,
// `onThisPhone`, when they are all there is): it names them and, with a search, offers to clear
// it. Filtered to the matches to sign, the way back to every match is the page's own All matches.
export function MatchesNoResults({
  search,
  state,
  onClearSearch,
  onThisPhone,
}: {
  search: string
  state: MatchesState
  onThisPhone?: boolean
  onClearSearch: () => void
}) {
  return (
    <div className="fm-empty">
      <b>{noMatchesTitle(search, state, onThisPhone)}</b>
      {search !== '' && (
        <Button variant="secondary" size="sm" onPress={onClearSearch}>
          Clear search
        </Button>
      )}
    </div>
  )
}
