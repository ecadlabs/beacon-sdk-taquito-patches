import React from 'react'
import { useBeaconUiAction } from '../../actions/useBeaconUiAction'
import type { BeaconUiAction } from '../../actions/registry'
import './button-icon.css'

interface ButtonIconProps {
  action: BeaconUiAction
  onAction: () => unknown
  children: React.ReactNode
  className?: string
  ariaLabel?: string
}

export const ButtonIcon: React.FC<ButtonIconProps> = ({
  action,
  onAction,
  children,
  className = '',
  ariaLabel
}) => {
  const bind = useBeaconUiAction('custom', action, onAction, { label: ariaLabel })

  return (
    <div className={`button-icon ${className}`} aria-label={ariaLabel} {...bind}>
      {children}
    </div>
  )
}
