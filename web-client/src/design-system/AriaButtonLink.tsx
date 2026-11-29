import { Link as AriaLink, type LinkProps } from 'react-aria-components'
import { type ButtonSize, type ButtonVariant } from './Button.tsx'

// React Aria's Link drawn as kit.css's link button (fm-btn--link), or, with a variant, as a button
// of that variant (and size, as Button has), for navigation that is a card's action (e.g. "Open
// scoring"). Unrouted: use ButtonLink, which is this wired to TanStack Router.
export function AriaButtonLink({
  variant,
  size,
  ...props
}: LinkProps & { variant?: ButtonVariant; size?: ButtonSize }) {
  const className = ['fm-btn', `fm-btn--${variant ?? 'link'}`, size && `fm-btn--${size}`]
    .filter(Boolean)
    .join(' ')
  return <AriaLink {...props} className={className} />
}
