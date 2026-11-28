import { useLocale } from 'react-aria'

// Counts of users in the user's locale: the number ("1,048") and the noun that goes with it.
export function useUserNumbers() {
  const { locale } = useLocale()
  const numbers = new Intl.NumberFormat(locale)
  const plurals = new Intl.PluralRules(locale)
  return {
    format: (n: number) => numbers.format(n),
    users: (n: number) => (plurals.select(n) === 'one' ? 'user' : 'users'),
  }
}
