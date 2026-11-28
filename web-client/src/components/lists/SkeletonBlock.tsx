// One static placeholder block of a skeleton row (the kit's .fm-skeleton; no shimmer), shaped
// like what will load there: a line of text, or `round` for an avatar. A skeleton row is hidden
// from assistive technology; its list is aria-busy and its result count says it's loading.
export function SkeletonBlock({
  width,
  height,
  round,
}: {
  width: string
  height: number
  round?: boolean
}) {
  return (
    <span
      className="fm-skeleton"
      style={{ display: 'block', width, height, borderRadius: round ? '50%' : undefined }}
    />
  )
}
