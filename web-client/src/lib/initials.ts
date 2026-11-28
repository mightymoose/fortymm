// A username's avatar initials: the first letters of its first two words (agile-meerkat-4b8z is
// AM, lin.chen is LC, meera_p is MP), or the first two letters of a one-word name (dkowalski is
// DK).
export function initialsOf(username: string): string {
  const words = username.split(/[-_.\s]+/).filter(Boolean)
  const letters = words.length > 1 ? words[0].charAt(0) + words[1].charAt(0) : username.slice(0, 2)
  return letters.toUpperCase()
}
