import { type ReactNode, type Ref } from 'react'
import './lists.css'

// What sits after a list's last row: a Load more button, the error when the next page failed, or
// the end of the list (EndOfList). `ref` is for useLoadOnView, to load the next page once it is
// scrolled near.
export function ListEnd({ ref, children }: { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <div className="list-end" ref={ref}>
      {children}
    </div>
  )
}
