import type { MatchesState } from '../matches-query.ts'

// What the matches list says when the search and state filter keep none of the server's matches
// (which do exist: with neither, it is empty instead).
export function noMatchesTitle(search: string, state: MatchesState) {
  const matches =
    state === 'all'
      ? 'No matches'
      : state === 'official'
        ? 'No official matches'
        : 'No matches waiting for your signature'
  return search === '' ? matches : `${matches} with a player matching “${search}”`
}
