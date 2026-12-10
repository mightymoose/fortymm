import { recentOpponentsLimit } from './recent-opponents-query.ts'

// Placeholder cards, as many as the panel shows, while the recent opponents load.
export function RecentOpponentsSkeleton() {
  return (
    <div className="new-match__recent" role="status" aria-label="Loading recent opponents">
      {Array.from({ length: recentOpponentsLimit }, (_, i) => (
        <div key={i} className="new-match__recent-card fm-skeleton" aria-hidden="true" />
      ))}
    </div>
  )
}
