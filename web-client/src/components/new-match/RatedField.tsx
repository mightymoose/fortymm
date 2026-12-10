import { Switch } from '../../design-system/Switch.tsx'

// Rated: can be switched on only once an opponent is chosen, since a rating is against someone;
// until then the line under it says so.
export function RatedField({
  rated,
  hasOpponent,
  onChange,
}: {
  rated: boolean
  hasOpponent: boolean
  onChange: (rated: boolean) => void
}) {
  return (
    <div className="fm-field">
      <Switch isDisabled={!hasOpponent} isSelected={rated} onChange={onChange}>
        Rated
      </Switch>
      {!hasOpponent && <p className="fm-help">Choose an opponent to play a rated match.</p>}
    </div>
  )
}
