import { Button } from '../../design-system/Button.tsx'

// The users list when no username contains the search: it names the search and offers to clear
// it.
export function UsersNoResults({
  search,
  onClearSearch,
}: {
  search: string
  onClearSearch: () => void
}) {
  return (
    <div className="fm-empty">
      <b>No users match “{search}”</b>
      <Button variant="secondary" size="sm" onPress={onClearSearch}>
        Clear search
      </Button>
    </div>
  )
}
