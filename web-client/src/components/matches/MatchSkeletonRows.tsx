import { SkeletonBlock } from '../lists/SkeletonBlock.tsx'

// The sides' name lines' widths, so the rows don't all look the same.
const widths = [
  ['46%', '38%'],
  ['58%', '50%'],
  ['40%', '61%'],
  ['52%', '44%'],
  ['63%', '36%'],
  ['44%', '55%'],
  ['56%', '42%'],
  ['38%', '49%'],
  ['60%', '46%'],
  ['48%', '57%'],
]

// Placeholder rows shaped like MatchListRow while matches load: ten for the first page, two below
// the rows for the next. A head line, then each side's name and games box.
export function MatchSkeletonRows({ count }: { count: number }) {
  return widths.slice(0, count).map(([first, second], i) => (
    <li key={i} className="match-skeleton" aria-hidden="true">
      <span className="match-skeleton__head">
        <SkeletonBlock width="54%" height={10} />
      </span>
      <SkeletonBlock width={first} height={14} />
      <SkeletonBlock width="30px" height={26} />
      <SkeletonBlock width={second} height={14} />
      <SkeletonBlock width="30px" height={26} />
    </li>
  ))
}
