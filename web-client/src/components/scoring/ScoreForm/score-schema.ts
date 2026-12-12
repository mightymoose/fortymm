import { z } from 'zod'

// The score form's rules, the one place they are written. The form holds what is typed in each
// field, as text; the schema turns it into a score, `[yours, theirs]`, or says why it can't be
// saved. The rules are a table tennis game's, with the older build's words (its
// src/scoring/scoring.ts), until the core has them.

export const bothScoresMessage = 'Enter both scores to save this game.'
export const wholeNumberMessage = 'Enter each score as a whole number from 0 to 99.'

// Where a whole score's refusal goes: the form's, not a field's.
export const refusalPath = 'root'

export type Score = readonly [number, number]

// Why a game's final score is illegal, or null when it is legal. A game is to 11 and has no tie;
// once both sides reach 10 the winner leads by exactly 2; each side is at most 99.
function illegalGameReason([a, b]: Score): string | null {
  const winner = Math.max(a, b)
  const loser = Math.min(a, b)
  if (winner > 99) return 'Each side can score at most 99 points.'
  if (winner < 11) return 'The winning side must reach at least 11 points.'
  if (a === b) return 'A game cannot end in a tie.'
  if (winner === 11 && loser > 9) return 'At 10–10 the game enters deuce — the winner must lead by 2.'
  if (winner > 11) {
    if (loser < 10) return 'A game can only go past 11 once both sides reach 10.'
    if (winner - loser !== 2) return 'In a deuce game the winner leads by exactly 2 points.'
  }
  return null
}

export const scoreSchema = z
  .object({ yours: z.string().trim(), theirs: z.string().trim() })
  .superRefine(({ yours, theirs }, context) => {
    // An empty field: "Enter both scores", on each empty one, so focus goes to the first of them.
    if (yours === '' || theirs === '') {
      for (const [path, value] of [
        ['yours', yours],
        ['theirs', theirs],
      ] as const)
        if (value === '') context.addIssue({ code: 'custom', path: [path], message: bothScoresMessage })
      return
    }
    // The score is wrong, not one side of it, so the reason goes on the pair. Path `root`:
    // zodResolver puts it in React Hook Form's `errors.root`.
    const reason = [yours, theirs].every((points) => /^\d+$/.test(points))
      ? illegalGameReason([Number(yours), Number(theirs)])
      : wholeNumberMessage
    if (reason !== null) context.addIssue({ code: 'custom', path: [refusalPath], message: reason })
  })
  .transform(({ yours, theirs }): Score => [Number(yours), Number(theirs)])

// What the form holds.
export type ScoreValues = z.input<typeof scoreSchema>

export const scoreDefaults: ScoreValues = { yours: '', theirs: '' }

// The refusal of a whole score, if there is one (none for a legal score, or while a field is
// empty).
export function refusalOf(values: ScoreValues): string | undefined {
  return scoreSchema.safeParse(values).error?.issues.find(({ path }) => path[0] === refusalPath)
    ?.message
}
