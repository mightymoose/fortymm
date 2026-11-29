import { findIgnoringCase } from '../../lib/find-ignoring-case.ts'
import './lists.css'

// `text` with the first place it contains `search`, ignoring case, marked (<mark>): how a row
// shows why it matched its list's search. With no search, or no match, the text alone.
export function Highlight({ text, search }: { text: string; search: string }) {
  const found = findIgnoringCase(text, search)
  if (!found) return text
  return (
    <>
      {text.slice(0, found.start)}
      <mark className="list-highlight">{text.slice(found.start, found.end)}</mark>
      {text.slice(found.end)}
    </>
  )
}
