import { type ReactNode } from 'react'
import './lists.css'

// The last row's been reached: a line, set between two rules ("End of list · 140 players"). The
// words are one span, so the rules' flex gap doesn't open up between them.
export function EndOfList({ children }: { children: ReactNode }) {
  return (
    <p className="list-end__rule">
      <span>{children}</span>
    </p>
  )
}
