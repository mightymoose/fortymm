// The environment number a record must carry (design section 4, "Body layout"; core/FORMAT.md
// section 4: 1 production, 2 UAT, 3 development). A device signs offline, so it cannot ask the
// server: each build is made for one deployment, and its number is fixed when the app is built,
// from VITE_FORTYMM_ENVIRONMENT. vite.config.ts refuses to build without a valid one, and the
// journal refuses to save if the build somehow has none (src/device/environment.ts).

// The environment `value` names: a whole number written in digits only (no sign, spaces,
// underscores or exponent), from 0 to 2^53 - 1. Anything else, a missing value included, is
// undefined.
export function environmentNumber(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return undefined
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : undefined
}
