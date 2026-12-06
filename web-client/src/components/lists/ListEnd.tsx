import { useLayoutEffect, useRef } from 'react'
import { Alert } from '../../design-system/Alert.tsx'
import { Button } from '../../design-system/Button.tsx'
import { Icon } from '../../design-system/Icon.tsx'
import { useCount } from '../../lib/useCount.ts'
import { useLoadOnView } from '../../lib/useLoadOnView.ts'
import { useOnline } from '../../lib/useOnline.ts'
import { EndOfList } from './EndOfList.tsx'
import './lists.css'

// What sits after a list's last row, from its infinite query: Load more (with "25 of 140 shown")
// while there are more pages, busy while the next one loads (a Retry too); the error, with Retry,
// when it failed; or the end of the list (EndOfList). The next page also loads on its own once
// this is scrolled near (useLoadOnView); Load more is the same action, for keyboard and screen
// reader users. `noun` is what the list holds ({ one: 'player', other: 'players' }), `shown` how
// many rows are loaded and `total` how many there are.
//
// Offline, TanStack Query holds the next page's request until the device is back, and then sends
// it on its own; Load more could only queue the same held request. So, offline, the button gives
// way to a line saying the rest will load once back online, in the live region so it is heard.
export function ListEnd({
  noun,
  shown,
  total,
  hasNextPage,
  isFetchingNextPage,
  isFetchNextPageError,
  fetchNextPage,
}: {
  noun: { one: string; other: string }
  shown: number
  total: number
  hasNextPage: boolean
  isFetchingNextPage: boolean
  isFetchNextPageError: boolean
  fetchNextPage: () => unknown
}) {
  const { format, noun: nounFor } = useCount(noun)
  const online = useOnline()
  // TanStack keeps isFetchNextPageError until a fetch succeeds, so a Retry in flight would still
  // count as failed; it shows as any next page loading does instead.
  const failed = isFetchNextPageError && !isFetchingNextPage
  const waitsForConnection = !online && hasNextPage && !failed
  const loadOnView = useLoadOnView({
    canLoad: hasNextPage && !isFetchingNextPage && !failed,
    load: fetchNextPage,
  })
  // Load more and Retry take each other's place as the next page loads or fails, so the one just
  // pressed goes and focus would fall to the page: it moves to the one taking its place, until
  // focus is moved elsewhere.
  const end = useRef<HTMLDivElement>(null)
  const keepsFocus = useRef(false)
  const press = () => {
    keepsFocus.current = true
    fetchNextPage()
  }
  useLayoutEffect(() => {
    if (keepsFocus.current && document.activeElement === document.body) {
      end.current?.querySelector('button')?.focus()
    }
  }, [failed])
  return (
    <div
      className="list-end"
      ref={(element) => {
        end.current = element
        loadOnView(element)
      }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          keepsFocus.current = false
        }
      }}
    >
      {failed ? (
        <Alert
          tone="error"
          title={`Couldn’t load more ${noun.other}`}
          actions={
            <Button variant="primary" size="sm" onPress={press}>
              <Icon name="rotate-cw" />
              Retry
            </Button>
          }
        >
          The server didn’t answer. The <span className="num">{format(shown)}</span>{' '}
          {nounFor(shown)} above are still here.
        </Alert>
      ) : waitsForConnection ? null : hasNextPage ? (
        <>
          <Button variant="secondary" isPending={isFetchingNextPage} onPress={press}>
            {isFetchingNextPage ? `Loading more ${noun.other}…` : `Load more ${noun.other}`}
          </Button>
          {!isFetchingNextPage && (
            <p className="fm-help">
              <span className="num">{format(shown)}</span> of{' '}
              <span className="num">{format(total)}</span> shown
            </p>
          )}
        </>
      ) : (
        <EndOfList>
          End of list · <span className="num">{format(total)}</span> {nounFor(total)}
        </EndOfList>
      )}
      <p className={waitsForConnection ? 'fm-help' : 'fm-sr'} role="status">
        {waitsForConnection
          ? `You’re offline. More ${noun.other} will load when you’re back online.`
          : isFetchingNextPage
            ? `Loading more ${noun.other}`
            : ''}
      </p>
    </div>
  )
}
