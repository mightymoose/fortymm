import { expect, test } from 'vitest'
import { bothScoresMessage, scoreSchema } from './score-schema.ts'

const issues = (yours: string, theirs: string) =>
  scoreSchema.safeParse({ yours, theirs }).error?.issues.map(({ path, message }) => ({
    path: path.join('.'),
    message,
  }))

test.each([
  ['11', '7', [11, 7]],
  ['3', '11', [3, 11]],
  ['11', '9', [11, 9]],
  ['12', '10', [12, 10]],
  ['20', '22', [20, 22]],
  ['07', '11', [7, 11]],
  [' 11 ', '7', [11, 7]],
])('%s–%s is a game, %j', (yours, theirs, score) => {
  expect(scoreSchema.parse({ yours, theirs })).toEqual(score)
})

test.each([
  ['11', '11', 'A game cannot end in a tie.'],
  ['10', '8', 'The winning side must reach at least 11 points.'],
  ['11', '10', 'At 10–10 the game enters deuce — the winner must lead by 2.'],
  ['13', '9', 'A game can only go past 11 once both sides reach 10.'],
  ['14', '10', 'In a deuce game the winner leads by exactly 2 points.'],
  ['100', '98', 'Each side can score at most 99 points.'],
  ['1a', '11', 'Enter each score as a whole number from 0 to 99.'],
  ['-3', '11', 'Enter each score as a whole number from 0 to 99.'],
  ['11', '7.5', 'Enter each score as a whole number from 0 to 99.'],
])('%s–%s is refused on both fields: %s', (yours, theirs, message) => {
  expect(issues(yours, theirs)).toEqual([
    { path: 'yours', message },
    { path: 'theirs', message },
  ])
})

test('an empty field is asked for on that field', () => {
  expect(issues('11', '')).toEqual([{ path: 'theirs', message: bothScoresMessage }])
})

test('two empty fields are asked for on each', () => {
  expect(issues('', '')).toEqual([
    { path: 'yours', message: bothScoresMessage },
    { path: 'theirs', message: bothScoresMessage },
  ])
})
