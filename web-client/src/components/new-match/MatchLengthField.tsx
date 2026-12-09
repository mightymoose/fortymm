import { SegmentedControl } from '../../design-system/SegmentedControl.tsx'

import { bestOfs, type BestOf } from '../../lib/best-of.ts'

// What a length means, said once, under the choices.
function formatLine(bestOf: BestOf) {
  const games = Math.ceil(bestOf / 2)
  return `First to ${games} ${games === 1 ? 'game' : 'games'}. Games to 11, win by 2.`
}

const options = bestOfs.map((n) => ({ id: String(n), label: n === 1 ? '1 game' : `Best of ${n}` }))

// The match format: the design system's segmented control, one option per length ("1 game",
// "Best of 3", "Best of 5", "Best of 7"), with what the choice means under it.
export function MatchLengthField({
  bestOf,
  onChange,
}: {
  bestOf: BestOf
  onChange: (bestOf: BestOf) => void
}) {
  return (
    <div className="fm-field">
      {/* The control is named "Match format" itself; this is that name, shown. */}
      <span className="fm-label" aria-hidden="true">
        Match format
      </span>
      <SegmentedControl
        aria-label="Match format"
        options={options}
        defaultSelectedId={String(bestOf)}
        onChange={(id) => onChange(Number(id) as BestOf)}
      />
      <p className="fm-help">{formatLine(bestOf)}</p>
    </div>
  )
}
