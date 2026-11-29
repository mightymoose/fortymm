import { onlineManager, useQueryErrorResetBoundary } from '@tanstack/react-query'
import { type ReactNode, Suspense } from 'react'
import { ErrorBoundary } from 'react-error-boundary'
import { isNetworkError } from '../../lib/network-error.ts'
import { useOnline } from '../../lib/useOnline.ts'

// Where a list screen's list goes, under its header. `children` is the list, which suspends until
// its first page is in: `skeleton` stands in for it until then. If that page fails, `loadFailed`
// with a Retry instead; if it got no response at all, `offline`. Offline (TanStack Query's online
// state) before the first page has arrived there is nothing to show, so `offline` again; rows
// already loaded stay. Try again, from TanStack's offline, tries anyway: the request then says
// whether the device is back. `offline` and `loadFailed` may suspend too (on what the device has
// saved itself, say): `skeleton` stands in for them as well. `resetKeys` are what the list shows
// (its search, its filter): a new one tries again after a failure.
export function ListBoundary({
  hasFirstPage,
  resetKeys,
  skeleton,
  offline,
  loadFailed,
  children,
}: {
  hasFirstPage: boolean
  resetKeys: unknown[]
  skeleton: ReactNode
  offline: (onTryAgain: () => void) => ReactNode
  loadFailed: (onRetry: () => void) => ReactNode
  children: ReactNode
}) {
  const online = useOnline()
  const { reset } = useQueryErrorResetBoundary()
  if (!online && !hasFirstPage) {
    return <Suspense fallback={skeleton}>{offline(() => onlineManager.setOnline(true))}</Suspense>
  }

  return (
    <ErrorBoundary
      onReset={reset}
      resetKeys={resetKeys}
      fallbackRender={({ error, resetErrorBoundary }) => (
        <Suspense fallback={skeleton}>
          {isNetworkError(error) ? offline(resetErrorBoundary) : loadFailed(resetErrorBoundary)}
        </Suspense>
      )}
    >
      <Suspense fallback={skeleton}>{children}</Suspense>
    </ErrorBoundary>
  )
}
