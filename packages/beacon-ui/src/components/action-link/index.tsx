import React from 'react'
import { useBeaconUiAction } from '../../actions/useBeaconUiAction'

interface ActionLinkProps {
  href: string
  className?: string
  /** `_blank` opens a new tab without opener or referrer, like the plain anchor did. */
  target?: '_blank'
  children: React.ReactNode
}

/** An anchor whose plain click is the `link/open` action for its own href. */
export const ActionLink: React.FC<ActionLinkProps> = ({ href, className, target, children }) => {
  const bind = useBeaconUiAction(
    'link',
    { type: 'link/open', href },
    // _self navigates this tab like a plain link; _blank drops opener and referrer.
    () =>
      target === '_blank'
        ? window.open(href, '_blank', 'noopener,noreferrer')
        : window.open(href, '_self'),
    { label: typeof children === 'string' ? children : undefined }
  )

  return (
    <a
      className={className}
      href={href}
      target={target}
      rel={target ? 'noopener noreferrer' : undefined}
      {...bind}
    >
      {children}
    </a>
  )
}
