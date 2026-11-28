import { Alert } from '../../design-system/Alert.tsx'
import { Button } from '../../design-system/Button.tsx'
import { Icon } from '../../design-system/Icon.tsx'

// The users list while the device is offline. Users come only from the server, so there is
// nothing to show until it is back.
export function UsersOffline({ onTryAgain }: { onTryAgain: () => void }) {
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
      Users load from the server, so there’s nothing to show until this device is back online.
    </Alert>
  )
}
