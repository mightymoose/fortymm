import { useEffect } from 'react'
import { useInView } from 'react-intersection-observer'

// Loads a list's next page on its own once its end (the element `ref` goes on) is scrolled within
// a screen of view, and keeps loading while it stays there, as long as `canLoad`. A list's Load
// more button is the same action, for keyboard and screen reader users.
export function useLoadOnView({ canLoad, load }: { canLoad: boolean; load: () => void }) {
  const { ref, inView } = useInView({ rootMargin: '0px 0px 100% 0px' })
  useEffect(() => {
    if (inView && canLoad) load()
  }, [inView, canLoad, load])
  return ref
}
