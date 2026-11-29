// "Games", at the end of a matches list's head row, over the list's games boxes (matches.css).
// Each row's link already says "Games won", so this is hidden from assistive technology.
export function GamesColumnLabel() {
  return (
    <span className="match-columns__games" aria-hidden="true">
      Games
    </span>
  )
}
