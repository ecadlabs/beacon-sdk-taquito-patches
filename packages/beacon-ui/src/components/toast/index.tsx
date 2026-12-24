import React, { useState, useEffect } from 'react'
import { getBeaconMessages, interpolateBeaconMessage } from '@ecadlabs/beacon-types'
import { CloseIcon } from '../icons'
import { Loader } from '../loader'
import { isMobileOS } from '../../utils/platform'
import { ToastProps } from '../../ui/common'
import { runUICallback } from '../../utils/callback'
import { ButtonIcon } from '../button-icon/button-icon'
import {
  BeaconUiSurfaceOpen,
  useBeaconUiAction,
  useBeaconUiHandler
} from '../../actions/useBeaconUiAction'
import { useDrag } from './hooks/useDrag'

const ToastActionButton: React.FC<{ index: number; label: string; onAction: () => void }> = ({
  index,
  label,
  onAction
}) => {
  const bind = useBeaconUiAction('custom', { type: 'toast/runAction', index }, onAction, { label })

  return (
    <div className="toast-action-button" {...bind}>
      {label}
    </div>
  )
}

const OpenWalletButton: React.FC<{ onOpen: () => void }> = ({ onOpen }) => {
  const { ui } = getBeaconMessages()
  const bind = useBeaconUiAction(
    'custom',
    { type: 'toast/openWallet' },
    () => runUICallback(onOpen, 'Toast', 'openWalletAction'),
    { label: ui.openWallet }
  )

  return (
    <div className="toast-action-button" {...bind}>
      {ui.openWallet}
    </div>
  )
}

function parseWallet(
  inputString: string,
  walletInfo: {
    deeplink?: string
    icon?: string
    name: string
    type?: string
  }
) {
  const { aria } = getBeaconMessages()
  const regex = /({{\s*wallet\s*}})/g
  const parts = inputString.split(regex)

  return parts.map((part, index) => {
    if (part.match(regex)) {
      return (
        <span key={index} className="toast-wallet-inline">
          {walletInfo.icon && (
            <img
              draggable={false}
              src={walletInfo.icon}
              alt={interpolateBeaconMessage(aria.walletIconAlt, { wallet: walletInfo.name })}
            />
          )}
          <h3>
            <bdi>{walletInfo.name}</bdi>
          </h3>
        </span>
      )
    } else if (part.length > 0) {
      return (
        <p key={index} className="toast-label">
          {part}
        </p>
      )
    }

    return null
  })
}

export const Toast: React.FC<ToastProps> = (props: ToastProps) => {
  const { dapp, aria } = getBeaconMessages()
  const [showMoreInfo, setShowMoreInfo] = useState<boolean>(true)
  const hasWalletObject = /\{\{\s*wallet\s*\}\}/.test(props.label) && Boolean(props.walletInfo)
  const localizedSentPrefix = dapp.requestSent.replace(/\{\{\s*wallet\s*\}\}/g, '').trim()
  const isRequestSentToast =
    props.state === 'loading' ||
    props.label.includes('Request sent to') ||
    (localizedSentPrefix.length > 0 && props.label.includes(localizedSentPrefix))

  // Track the toast position (x, y)
  const [[x, y], setPosition] = useState<[number, number]>([0, 0])
  // Track if the entrance animation (toastIn) has ended
  const [animationEnded, setAnimationEnded] = useState(false)

  const isMobile = isMobileOS(window)

  const move = useBeaconUiHandler(
    { type: 'toast/move', x: 0, y: 0 },
    (dispatched) => {
      if (dispatched.type === 'toast/move') {
        setPosition([dispatched.x, dispatched.y])
      }
    },
    { enabled: props.open && !isMobile }
  )
  const dragProps = useDrag(move.dispatchOwnAction, props.open, [x, y], !isMobile)

  useEffect(() => {
    if (!isRequestSentToast) {
      setShowMoreInfo(true)

      return
    }
    setShowMoreInfo(false)
    const timer = setTimeout(() => {
      setShowMoreInfo(true)
    }, 3000)

    return () => clearTimeout(timer)
  }, [isRequestSentToast])

  // Reset the animation and drag state when the toast opens or closes
  useEffect(() => {
    setPosition([0, 0])
    if (props.open) {
      setAnimationEnded(false)
    }
  }, [props.open])

  // When an animation ends, only update state if the toast is open (i.e. toastIn just finished)
  const handleAnimationEnd = () => {
    if (props.open) {
      setAnimationEnded(true)
    }
  }

  const resolvedAnnouncement = [
    hasWalletObject && props.walletInfo
      ? props.label.replace(/\{\{\s*wallet\s*\}\}/g, props.walletInfo.name)
      : props.label,
    ...(props.actions && showMoreInfo ? props.actions.map((a) => a.text) : [])
  ]
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 0)
    .join('. ')

  return (
    <BeaconUiSurfaceOpen.Provider value={props.open}>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-label={resolvedAnnouncement}
        onAnimationEnd={handleAnimationEnd}
        style={{
          transform: `translate3d(${x}px, ${y}px, 0)`,
          touchAction: 'none',
          // If the toast is open and the entrance animation is complete, remove inline animation
          // so that drag transforms take effect. Otherwise (e.g. toast is closing) let CSS handle it.
          animation: props.open && animationEnded ? 'none' : undefined
        }}
        className={props.open ? 'toast-wrapper-show' : 'toast-wrapper-hide'}
        {...dragProps}
      >
        <div className="toast-header">
          <Loader />
          {hasWalletObject && props.walletInfo ? (
            <div className="toast-content">{parseWallet(props.label, props.walletInfo)}</div>
          ) : (
            <p className="toast-label toast-content">{props.label}</p>
          )}

          {!isMobile && props.openWalletAction && (
            <OpenWalletButton onOpen={props.openWalletAction} />
          )}

          <ButtonIcon
            ariaLabel={aria.closeToast}
            action={{ type: 'toast/close' }}
            onAction={props.onClickClose}
          >
            <CloseIcon />
          </ButtonIcon>
        </div>

        {props.actions && showMoreInfo && (
          <div className="toast-body">
            {props.actions.map((action, index) => (
              <div key={index} className="toast-action-wrapper">
                <p className={`toast-action-label ${action.isBold ? 'toast-action-bold' : ''}`}>
                  {action.text}
                </p>
                {action.actionText && (
                  <ToastActionButton
                    index={index}
                    label={action.actionText}
                    onAction={() =>
                      runUICallback(() => action.actionCallback?.(), 'Toast', 'actionCallback')
                    }
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </BeaconUiSurfaceOpen.Provider>
  )
}
