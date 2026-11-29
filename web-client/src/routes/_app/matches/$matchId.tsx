import { createFileRoute } from '@tanstack/react-router'
import { MatchScreen } from '../../../components/MatchScreen.tsx'

export const Route = createFileRoute('/_app/matches/$matchId')({
  component: MatchScreen,
})
