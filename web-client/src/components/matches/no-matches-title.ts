import type { MatchesState } from '../matches-query.ts'

// What the matches list says when the search and state filter keep none of the server's matches
// (which do exist: with neither, it is empty instead), or, `onThisPhone`, none of the matches saved
// on this phone.
export function noMatchesTitle(search: string, state: MatchesState, onThisPhone = false) {
  const matches =
    state === 'all'
      ? 'No matches'
      : state === 'official'
        ? 'No official matches'
        : 'No matches waiting for your signature'
  const where = onThisPhone ? `${matches} on this phone` : matches
  return search === '' ? where : `${where} with a player matching “${search}”`
}
