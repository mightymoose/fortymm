// One static placeholder block of a skeleton row (the kit's .fm-skeleton; no shimmer), shaped
// like the line of text that will load there. A skeleton row is hidden from assistive technology;
// its list is aria-busy and its result count says it's loading.
export function SkeletonBlock({ width, height }: { width: string; height: number }) {
  return <span className="fm-skeleton" style={{ display: 'block', width, height }} />
}
