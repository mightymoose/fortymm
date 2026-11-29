import { type ReactNode } from 'react'
import { Alert } from '../../design-system/Alert.tsx'
import { Button } from '../../design-system/Button.tsx'
import { Icon } from '../../design-system/Icon.tsx'

// A list while the device is offline with none of it loaded: the rows come only from the server,
// so there is nothing to show until it is back. `children` says so for this list.
export function ListOffline({
  onTryAgain,
  children,
}: {
  onTryAgain: () => void
  children: ReactNode
}) {
  return (
    <Alert
      tone="error"
      icon="wifi-off"
      title="You’re offline"
      actions={
        <Button variant="secondary" size="sm" onPress={onTryAgain}>
          <Icon name="rotate-cw" />
          Try again
        </Button>
      }
    >
      {children}
    </Alert>
  )
}
