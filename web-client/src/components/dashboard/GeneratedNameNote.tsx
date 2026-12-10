import { useQuery } from '@tanstack/react-query'
import { ButtonLink } from '../../design-system/ButtonLink.tsx'
import { whoamiQuery } from '../../device/whoami-query.ts'

// A quiet note under the welcome for someone still using the name the site picked for them, with
// a way to change it. Changing it is optional, so this asks nothing of them.
//
// Whether the name was picked for them comes from the identity, never from the name's text: a
// guest account cannot choose a name (design 8.6), so a guest's username is always the generated
// one. Once accounts can choose a name, this should read that from whoami instead. Shows nothing
// while the identity is being worked out, or when the device has none.
export function GeneratedNameNote() {
  const whoami = useQuery(whoamiQuery)
  if (!whoami.data?.ok) return null
  const { username, account } = whoami.data.identity
  if (account !== 'guest') return null

  return (
    <p className="generated-name-note">
      We picked a name to get you started: <span className="generated-name-note__name">{username}</span>.{' '}
      <ButtonLink to="/settings">Change your name</ButtonLink>
    </p>
  )
}
