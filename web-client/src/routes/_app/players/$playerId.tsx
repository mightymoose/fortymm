import { createFileRoute } from '@tanstack/react-router'
import { PlayerScreen } from '../../../components/PlayerScreen.tsx'

export const Route = createFileRoute('/_app/players/$playerId')({
  component: PlayerScreen,
})
