import { fromDate, getLocalTimeZone, toCalendarDate } from '@internationalized/date'
import { useLocale } from 'react-aria'

// When something last happened, as a list row says it: relative while it is recent ("now",
// "5 minutes ago", "2 hours ago" the same day, "yesterday", "3 days ago"), then the date ("Nov 19"),
// with its year once it isn't this year's ("Sep 2, 2025"). Days are calendar days in `timeZone`,
// so 11pm yesterday is "yesterday" even at 1am. All of it is Intl's, in the given locale.
export function formatRecency(at: Date, now: Date, locale: string, timeZone: string): string {
  const { relative, minutes, days, date } = parts(at, now, locale, timeZone)
  if (minutes < 1) return relative.format(0, 'second')
  if (minutes < 60) return relative.format(-minutes, 'minute')
  if (days === 0) return relative.format(-Math.floor(minutes / 60), 'hour')
  if (days < 7) return relative.format(-days, 'day')
  return date()
}

// When a match was played, as the matches list says it: as formatRecency up to the same day, then
// the day before with its time ("yesterday at 7:40 PM"), then the date ("Nov 24", "Sep 2, 2025").
// Only "at" is not Intl's.
export function formatPlayedAt(at: Date, now: Date, locale: string, timeZone: string): string {
  const { relative, days, date } = parts(at, now, locale, timeZone)
  if (days === 0) return formatRecency(at, now, locale, timeZone)
  if (days === 1) {
    const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone })
    return `${relative.format(-1, 'day')} at ${time.format(at)}`
  }
  return date()
}

function parts(at: Date, now: Date, locale: string, timeZone: string) {
  const day = toCalendarDate(fromDate(at, timeZone))
  const today = toCalendarDate(fromDate(now, timeZone))
  return {
    relative: new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }),
    minutes: Math.floor((now.getTime() - at.getTime()) / 60_000),
    days: today.compare(day),
    date: () =>
      new Intl.DateTimeFormat(locale, {
        month: 'short',
        day: 'numeric',
        year: day.year === today.year ? undefined : 'numeric',
        timeZone,
      }).format(at),
  }
}

// formatRecency in the user's locale (React Aria's) and time zone, as of now.
export function useRecency() {
  const { locale } = useLocale()
  return (at: Date) => formatRecency(at, new Date(), locale, getLocalTimeZone())
}

// formatPlayedAt in the user's locale and time zone, as of now.
export function usePlayedAt() {
  const { locale } = useLocale()
  return (at: Date) => formatPlayedAt(at, new Date(), locale, getLocalTimeZone())
}
