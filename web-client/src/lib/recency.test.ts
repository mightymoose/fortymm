import { describe, expect, it } from 'vitest'
import { formatPlayedAt, formatRecency } from './recency.ts'

const now = new Date('2026-11-28T15:00:00Z')
const recency = (iso: string, timeZone = 'UTC') =>
  formatRecency(new Date(iso), now, 'en-US', timeZone)

describe('formatRecency', () => {
  it('says now under a minute ago', () => {
    expect(recency('2026-11-28T14:59:30Z')).toBe('now')
  })

  it('counts minutes under an hour ago', () => {
    expect(recency('2026-11-28T14:48:00Z')).toBe('12 minutes ago')
  })

  it('counts hours earlier the same day', () => {
    expect(recency('2026-11-28T10:00:00Z')).toBe('5 hours ago')
  })

  it('says yesterday for the day before', () => {
    expect(recency('2026-11-27T20:00:00Z')).toBe('yesterday')
  })

  it('goes by calendar days in the time zone', () => {
    expect(recency('2026-11-28T02:00:00Z', 'America/New_York')).toBe('yesterday')
  })

  it('counts days within the week', () => {
    expect(recency('2026-11-25T09:00:00Z')).toBe('3 days ago')
  })

  it('gives the month and day from a week ago', () => {
    expect(recency('2026-11-21T09:00:00Z')).toBe('Nov 21')
  })

  it('adds the year when it isn’t this year', () => {
    expect(recency('2025-09-02T09:00:00Z')).toBe('Sep 2, 2025')
  })

  it('writes the date in the locale’s own order', () => {
    expect(formatRecency(new Date('2026-11-19T09:00:00Z'), now, 'en-GB', 'UTC')).toBe('19 Nov')
  })
})

describe('formatPlayedAt', () => {
  const playedAt = (iso: string, timeZone = 'UTC') =>
    formatPlayedAt(new Date(iso), now, 'en-US', timeZone)

  it('counts minutes under an hour ago', () => {
    expect(playedAt('2026-11-28T14:25:00Z')).toBe('35 minutes ago')
  })

  it('counts hours earlier the same day', () => {
    expect(playedAt('2026-11-28T13:00:00Z')).toBe('2 hours ago')
  })

  it('gives the time of a match the day before', () => {
    expect(playedAt('2026-11-27T19:40:00Z')).toBe('yesterday at 7:40 PM')
  })

  it('gives the time in the time zone', () => {
    expect(playedAt('2026-11-28T02:00:00Z', 'America/New_York')).toBe('yesterday at 9:00 PM')
  })

  it('gives the month and day from two days ago', () => {
    expect(playedAt('2026-11-26T09:00:00Z')).toBe('Nov 26')
  })

  it('adds the year when it isn’t this year', () => {
    expect(playedAt('2025-10-14T09:00:00Z')).toBe('Oct 14, 2025')
  })
})
