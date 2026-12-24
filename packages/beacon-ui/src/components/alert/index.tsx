import React, { useId, useLayoutEffect, useRef } from 'react'
import { getBeaconMessages } from '@ecadlabs/beacon-types'
import { CloseIcon, LeftIcon, LogoIcon } from '../icons'
import { Loader } from '../loader'
import { AlertProps } from '../../ui/common'
import { useIsMobile } from '../../ui/alert/hooks/useIsMobile'
import { ButtonIcon } from '../button-icon/button-icon'
import { ensureDialogFocus, getDialogFocusables, getRootActiveElement } from '../../utils/focus'
import type { BeaconUiAction } from '../../actions/registry'
import {
  BeaconUiSurfaceOpen,
  useBeaconUiAction,
  useBeaconUiHandler
} from '../../actions/useBeaconUiAction'

const Alert: React.FC<React.PropsWithChildren<AlertProps>> = (props) => {
  const isMobile = useIsMobile()
  const { ui, aria } = getBeaconMessages()
  const modalRef = useRef<HTMLDivElement>(null)
  const headingId = useId()
  const fallbackTitleId = `${headingId}-fallback`

  useLayoutEffect(() => {
    const modal = modalRef.current
    if (!modal) {
      return
    }
    const heading = modal.querySelector<HTMLElement>(
      '.info-title, .top-wallets-info h3, .qr-left h3'
    )
    if (heading) {
      if (!heading.id) {
        heading.id = headingId
      }
      modal.setAttribute('aria-labelledby', heading.id)
    } else {
      modal.setAttribute('aria-labelledby', fallbackTitleId)
    }
  })

  // Escape and a backdrop click have no control of their own, so the alert registers for them.
  const close = useBeaconUiHandler({ type: 'alert/close' }, props.onCloseClick, {
    enabled: props.open,
    label: aria.closeModal
  })
  // Focus moves inside the dialog are actions too, so Tab and dispatch share one path.
  const moveFocus = (dispatched: BeaconUiAction) => {
    const modal = modalRef.current
    if (!modal || dispatched.type !== 'alert/moveFocus') {
      return
    }
    const focusables = getDialogFocusables(modal)
    if (focusables.length === 0) {
      modal.focus()

      return
    }
    const active = getRootActiveElement(modal)
    const index = active ? focusables.indexOf(active) : -1
    const step = dispatched.direction === 'previous' ? -1 : 1
    const next =
      index < 0
        ? step > 0
          ? 0
          : focusables.length - 1
        : (index + step + focusables.length) % focusables.length
    focusables[next].focus()
  }
  const focusNext = useBeaconUiHandler({ type: 'alert/moveFocus', direction: 'next' }, moveFocus, {
    enabled: props.open
  })
  const focusPrevious = useBeaconUiHandler(
    { type: 'alert/moveFocus', direction: 'previous' },
    moveFocus,
    {
      enabled: props.open
    }
  )
  const toggleMore = useBeaconUiAction(
    'custom',
    { type: 'alert/toggleMore' },
    () => props.onClickShowMore?.(),
    {
      enabled: props.open && Boolean(props.extraContent) && !isMobile,
      label: props.showMore ? ui.showLess : ui.showMore
    }
  )

  const handleModalKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && close.dispatchOwnAction()) {
      e.preventDefault()
      e.stopPropagation()
    } else if (e.key === 'Tab' && (e.shiftKey ? focusPrevious : focusNext).dispatchOwnAction()) {
      e.preventDefault()
    }
  }

  return (
    <BeaconUiSurfaceOpen.Provider value={props.open}>
      <div
        className={props.open ? 'alert-wrapper-show' : 'alert-wrapper-hide'}
        onClick={() => {
          if (props.closeOnBackdropClick) {
            close.dispatchOwnAction()
          }
        }}
      >
        <div
          ref={modalRef}
          role="dialog"
          aria-modal={props.open ? 'true' : undefined}
          aria-hidden={props.open ? undefined : 'true'}
          aria-busy={props.loading ? 'true' : undefined}
          aria-labelledby={fallbackTitleId}
          tabIndex={-1}
          className={props.open ? 'alert-modal-show' : 'alert-modal-hide'}
          onClick={(e) => {
            e.stopPropagation()
          }}
          onKeyDown={handleModalKeyDown}
        >
          <span id={fallbackTitleId} className="alert-sr-only">
            {ui.connectWallet}
          </span>
          <div className="alert-header">
            {props.onBackClick ? (
              <ButtonIcon
                ariaLabel={aria.goBack}
                action={{ type: 'alert/back' }}
                onAction={() => {
                  props.onBackClick?.()
                  const modal = modalRef.current
                  if (modal) {
                    queueMicrotask(() => {
                      if (props.open) {
                        ensureDialogFocus(modal)
                      }
                    })
                  }
                }}
              >
                <LeftIcon />
              </ButtonIcon>
            ) : (
              <div className="alert-button-icon-empty"></div>
            )}
            <div className="alert-logo">
              <LogoIcon />
            </div>
            <ButtonIcon
              ariaLabel={aria.closeModal}
              action={{ type: 'alert/close' }}
              onAction={props.onCloseClick}
            >
              <CloseIcon />
            </ButtonIcon>
          </div>
          <div
            className="alert-modal-loading-wrapper"
            aria-hidden={!props.loading}
            style={
              props.loading
                ? {
                    opacity: 1,
                    transition: 'all ease 0.3s',
                    height: '14px',
                    overflow: 'unset',
                    width: 'unset'
                  }
                : {
                    opacity: 0,
                    transition: 'all ease 0.3s',
                    height: 0,
                    overflow: 'hidden',
                    width: 0
                  }
            }
          >
            <Loader />
          </div>
          <div className="alert-body" style={{ marginBottom: props.extraContent ? '' : '1.8em' }}>
            {props.children}
            {!isMobile && (
              <div
                className={props.showMore ? 'alert-body-extra-show' : 'alert-body-extra-hide'}
                aria-hidden={!props.showMore}
              >
                {props.extraContent && <div className="alert-divider"></div>}
                {props.showMore && props.extraContent}
              </div>
            )}
          </div>
          {!isMobile && props.extraContent && (
            <div className="alert-footer" aria-expanded={Boolean(props.showMore)} {...toggleMore}>
              {props.showMore ? ui.showLess : ui.showMore}
            </div>
          )}
        </div>
      </div>
    </BeaconUiSurfaceOpen.Provider>
  )
}

export { Alert }
