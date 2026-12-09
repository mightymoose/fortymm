// The match formats a new match offers: best of 1 (one game), 3, 5 or 7.
export const bestOfs = [1, 3, 5, 7] as const
export type BestOf = (typeof bestOfs)[number]
