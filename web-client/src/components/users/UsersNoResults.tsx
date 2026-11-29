import { Button } from '../../design-system/Button.tsx'

// The users list when no username contains the search: it names the search, says how usernames
// are made, and offers to clear it.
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
      <span>Usernames have no spaces. Try part of one, like “otter”.</span>
      <Button variant="secondary" size="sm" onPress={onClearSearch}>
        Clear search
      </Button>
    </div>
  )
}
