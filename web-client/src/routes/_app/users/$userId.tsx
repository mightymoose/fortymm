import { createFileRoute } from '@tanstack/react-router'
import { UserScreen } from '../../../components/UserScreen.tsx'

export const Route = createFileRoute('/_app/users/$userId')({
  component: UserScreen,
})
