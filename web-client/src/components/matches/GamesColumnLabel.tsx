// "Games" over the matches list's games boxes. Each row's link already says "Games won", so this
// is hidden from assistive technology.
export function GamesColumnLabel() {
  return (
    <div className="fm-match list-columns match-columns" data-state="final" aria-hidden="true">
      <div className="fm-match__p fm-match__cols">
        <span />
        <span />
        <span>Games</span>
      </div>
    </div>
  )
}
