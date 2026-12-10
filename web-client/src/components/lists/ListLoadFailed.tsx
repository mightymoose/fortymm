import { type ReactNode } from 'react'
import { Alert } from '../../design-system/Alert.tsx'
import { Button } from '../../design-system/Button.tsx'
import { Icon } from '../../design-system/Icon.tsx'

// A list when its first page failed with a server error, and Retry. `title` names what didn't
// load ("Couldn’t load players"); `children`, if given, says what there is instead; null leaves
// the title alone.
export function ListLoadFailed({
  title,
  onRetry,
  children,
}: {
  title: string
  onRetry: () => void
  children?: ReactNode | null
}) {
  return (
    <Alert
      tone="error"
      title={title}
      actions={
        <Button variant="primary" size="sm" onPress={onRetry}>
          <Icon name="rotate-cw" />
          Retry
        </Button>
      }
    >
      {children === undefined
        ? 'Something went wrong on our server. Your connection is fine, so trying again usually works.'
        : children}
    </Alert>
  )
}
