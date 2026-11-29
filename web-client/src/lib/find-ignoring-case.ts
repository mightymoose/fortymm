const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Where `part` first appears in `text`, ignoring case, as the [start, end) of that stretch of
// `text`; undefined if it doesn't, or if `part` is empty. A list's search matches this way, and
// its rows mark the stretch. A regular expression, not lower-casing both, so the stretch is
// measured in `text` even where a letter's lower case is a different length.
export function findIgnoringCase(text: string, part: string) {
  if (part === '') return undefined
  const found = new RegExp(escapeRegExp(part), 'iu').exec(text)
  return found ? { start: found.index, end: found.index + found[0].length } : undefined
}
