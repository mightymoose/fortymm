import { fromDate, getLocalTimeZone, toCalendarDate } from '@internationalized/date'
import { useLocale } from 'react-aria'

// When something last happened, as a list row says it: relative while it is recent ("now",
// "5 minutes ago", "2 hours ago" the same day, "yesterday", "3 days ago"), then the date ("Nov 19"),
// with its year once it isn't this year's ("Sep 2, 2025"). Days are calendar days in `timeZone`,
// so 11pm yesterday is "yesterday" even at 1am. All of it is Intl's, in the given locale.
export function formatRecency(at: Date, now: Date, locale: string, timeZone: string): string {
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000)
  const day = toCalendarDate(fromDate(at, timeZone))
  const today = toCalendarDate(fromDate(now, timeZone))
  const days = today.compare(day)

  if (minutes < 1) return relative.format(0, 'second')
  if (minutes < 60) return relative.format(-minutes, 'minute')
  if (days === 0) return relative.format(-Math.floor(minutes / 60), 'hour')
  if (days < 7) return relative.format(-days, 'day')
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    year: day.year === today.year ? undefined : 'numeric',
    timeZone,
  }).format(at)
}

// formatRecency in the user's locale (React Aria's) and time zone, as of now.
export function useRecency() {
  const { locale } = useLocale()
  return (at: Date) => formatRecency(at, new Date(), locale, getLocalTimeZone())
}
