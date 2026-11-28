// The users list's column labels, above its first row, wide only (users.css). Each row's link
// already says what its values are, so these are hidden from assistive technology.
export function UserColumns() {
  return (
    <div className="user-columns" aria-hidden="true">
      <span />
      <span>Username</span>
      <span>Account</span>
      <span className="user-columns__number">Matches</span>
      <span>Last played</span>
      <span />
    </div>
  )
}
