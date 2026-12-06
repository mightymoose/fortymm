import { Button } from '../../design-system/Button.tsx'

// The players list when no username contains the search: it names the search and offers to clear
// it.
export function PlayersNoResults({
  search,
  onClearSearch,
}: {
  search: string
  onClearSearch: () => void
}) {
  return (
    <div className="fm-empty">
      <b>No players match “{search}”</b>
      <Button variant="secondary" size="sm" onPress={onClearSearch}>
        Clear search
      </Button>
    </div>
  )
}
