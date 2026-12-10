import { useId } from 'react'
import { ButtonLink } from '../../design-system/ButtonLink.tsx'
import { Icon } from '../../design-system/Icon.tsx'

// The dashboard's welcome, in place of a bare heading: a short note from Ryan and the two things
// to do first, starting a match (the primary action, as on the matches list) and browsing matches.
export function Welcome() {
  const titleId = useId()
  return (
    <section className="welcome" aria-labelledby={titleId}>
      <h1 className="welcome__title" id={titleId}>
        Glad you’re here.
      </h1>
      <p>
        I’m building FortyMM to make keeping scores and running table tennis tournaments feel
        effortless.
      </p>
      <p>Free forever. No ads. And I’ll never sell your personal data.</p>
      <p>Make yourself at home. You can start a match whenever you’re ready.</p>
      <p className="welcome__signature">—Ryan</p>
      <div className="welcome__actions">
        <ButtonLink variant="primary" to="/matches/new">
          <Icon name="plus" />
          New match
        </ButtonLink>
        <ButtonLink variant="secondary" to="/matches">
          Browse matches
        </ButtonLink>
      </div>
    </section>
  )
}
