import { Button } from '../../../../design-system/Button.tsx'

// In the search's dropdown when a search fails: the message at the left, and Try again at the
// right, which repeats the same search. Pressing it leaves the focus in the field.
export function SearchFailed({ onTryAgain }: { onTryAgain: () => void }) {
  return (
    <span className="new-match__failed">
      <span className="new-match__failed-message">Couldn’t search for players</span>
      <Button variant="secondary" size="sm" preventFocusOnPress onPress={onTryAgain}>
        Try again
      </Button>
    </span>
  )
}
