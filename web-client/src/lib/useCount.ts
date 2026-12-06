import { useLocale } from 'react-aria'

// Counts of something in the user's locale: the number ("1,048") and the noun that goes with it,
// picked by Intl's plural rules from the noun's forms ({ one: 'player', other: 'players' }).
export function useCount(noun: { one: string; other: string }) {
  const { locale } = useLocale()
  const numbers = new Intl.NumberFormat(locale)
  const plurals = new Intl.PluralRules(locale)
  return {
    format: (n: number) => numbers.format(n),
    noun: (n: number) => (plurals.select(n) === 'one' ? noun.one : noun.other),
  }
}
