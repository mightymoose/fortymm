import { findIgnoringCase } from '../../lib/find-ignoring-case.ts'
import { Highlight } from './Highlight.tsx'
import './lists.css'

// A username in a row, the part the list's `search` matched marked (Highlight). A provisional one
// is a generated name the server hasn't confirmed, so only its four-character ending is certain:
// the words before it are grey with a dashed underline, and a "Provisional" tag says so in words.
// Assistive technology hears "brisk-wren-7k2q, provisional username; only the ending 7k2q is
// final" instead of the tag.
export function Username({
  username,
  isProvisional,
  search,
}: {
  username: string
  isProvisional?: boolean
  search: string
}) {
  if (!isProvisional) return <Highlight text={username} search={search} />

  const cut = username.lastIndexOf('-') + 1
  const ending = username.slice(cut)
  const found = findIgnoringCase(username, search)
  // username's [start, end), with the part of it the search matched marked.
  const part = (start: number, end: number) => {
    if (!found || found.end <= start || found.start >= end) return username.slice(start, end)
    const [from, to] = [Math.max(start, found.start), Math.min(end, found.end)]
    return (
      <>
        {username.slice(start, from)}
        <mark className="list-highlight">{username.slice(from, to)}</mark>
        {username.slice(to, end)}
      </>
    )
  }
  return (
    <span className="list-provisional">
      <span className="list-provisional__words">{part(0, cut)}</span>
      {part(cut, username.length)}
      <span className="fm-sr">, provisional username; only the ending {ending} is final</span>
      <span className="list-provisional__tag" aria-hidden="true">
        Provisional
      </span>
    </span>
  )
}
