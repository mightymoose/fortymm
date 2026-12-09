import { GeneratedNameNote } from './dashboard/GeneratedNameNote.tsx'
import { Welcome } from './dashboard/Welcome.tsx'
import './dashboard/dashboard.css'

// The dashboard, at /: a welcome with the first things to do and, for someone still using the
// name picked for them, a quiet way to change it. It has no other content yet; when it does, the
// welcome should stay for new users only.
export function DashboardScreen() {
  return (
    <div className="dashboard">
      <Welcome />
      <GeneratedNameNote />
    </div>
  )
}
