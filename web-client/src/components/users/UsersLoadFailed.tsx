import { Alert } from '../../design-system/Alert.tsx'
import { Button } from '../../design-system/Button.tsx'
import { Icon } from '../../design-system/Icon.tsx'

// The users list when its first page failed with a server error: no rows, and Retry.
export function UsersLoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <Alert
      tone="error"
      title="Couldn’t load users"
      actions={
        <Button variant="primary" size="sm" onPress={onRetry}>
          <Icon name="rotate-cw" />
          Retry
        </Button>
      }
    >
      Something went wrong on our server. Your connection is fine, so trying again usually works.
    </Alert>
  )
}
