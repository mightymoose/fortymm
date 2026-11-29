import { SkeletonBlock } from '../lists/SkeletonBlock.tsx'

// The name lines' widths, so the rows don't all look the same.
const widths = [
  ['62%', '48%'],
  ['44%', '36%'],
  ['71%', '52%'],
  ['38%', '48%'],
  ['55%', '36%'],
  ['66%', '52%'],
  ['47%', '48%'],
  ['58%', '36%'],
  ['40%', '52%'],
  ['69%', '48%'],
]

// Placeholder rows shaped like UserRow while users load: ten for the first page, two below the
// rows for the next. On phones a name line and a details line; wide, a block in each column
// (users.css).
export function UserSkeletonRows({ count }: { count: number }) {
  return widths.slice(0, count).map(([name, details], i) => (
    <li key={i} className="user-skeleton" aria-hidden="true">
      <SkeletonBlock width="36px" height={36} round />
      <span className="user-skeleton__lines">
        <SkeletonBlock width={name} height={14} />
        <span className="user-skeleton__narrow">
          <SkeletonBlock width={details} height={10} />
        </span>
        <span className="user-skeleton__wide">
          <SkeletonBlock width="64px" height={12} />
        </span>
        <span className="user-skeleton__wide user-skeleton__number">
          <SkeletonBlock width="32px" height={12} />
        </span>
        <span className="user-skeleton__wide user-skeleton__played">
          <SkeletonBlock width="88px" height={12} />
        </span>
      </span>
    </li>
  ))
}
