import { useEffect, useRef, useState } from 'react'

// Whether to show something that is `active`, without flicker: it shows only once it has been
// active for `delay` milliseconds, so something brief never shows, and once shown it stays for at
// least `minimum` milliseconds, then for as long as it is still active.
export function useDelayedPresence(
  active: boolean,
  { delay = 200, minimum = 1000 }: { delay?: number; minimum?: number } = {},
): boolean {
  const [shown, setShown] = useState(false)
  const shownAt = useRef(0)

  useEffect(() => {
    if (active === shown) return
    const wait = active ? delay : Math.max(0, minimum - (Date.now() - shownAt.current))
    const timer = setTimeout(() => {
      if (active) shownAt.current = Date.now()
      setShown(active)
    }, wait)
    return () => clearTimeout(timer)
  }, [active, shown, delay, minimum])

  return shown
}
