import { fireEvent, render } from '@testing-library/react'
import { Alert } from '../../src/components/alert'
import { Info } from '../../src/components/info'
import { Toast } from '../../src/components/toast'
import {
  dispatchBeaconUiAction,
  getBeaconUiState,
  type BeaconUiAction
} from '../../src/actions/registry'

// An alert or toast stays mounted with open=false while it fades out. Every control on it is
// still listed, and none may accept a click or a dispatch.

const enabledActions = () =>
  getBeaconUiState()
    .actions.filter((entry) => entry.enabled)
    .map((entry) => entry.action)

describe('controls on a surface that is fading out', () => {
  test('toast: open-wallet and action buttons ignore dispatches and clicks', () => {
    const onClickClose = vi.fn()
    const openWalletAction = vi.fn()
    const actionCallback = vi.fn()
    const props = {
      label: 'Waiting for the wallet',
      onClickClose,
      openWalletAction,
      actions: [{ text: 'Stuck?', actionText: 'Reset', actionCallback }]
    }
    const { container, rerender } = render(<Toast {...props} open={true} />)
    expect(enabledActions()).toEqual(
      expect.arrayContaining([{ type: 'toast/openWallet' }, { type: 'toast/runAction', index: 0 }])
    )

    rerender(<Toast {...props} open={false} />)

    expect(enabledActions()).toEqual([])
    const actions: BeaconUiAction[] = [
      { type: 'toast/close' },
      { type: 'toast/openWallet' },
      { type: 'toast/runAction', index: 0 }
    ]
    for (const action of actions) {
      expect(dispatchBeaconUiAction(action), action.type).toBe(false)
    }
    container.querySelectorAll('[data-beacon-action]').forEach((el) => fireEvent.click(el))
    expect(openWalletAction).not.toHaveBeenCalled()
    expect(actionCallback).not.toHaveBeenCalled()
    expect(onClickClose).not.toHaveBeenCalled()
  })

  test('alert: a second alert/close control that re-registers during fade-out stays disabled', () => {
    // InfoAlert renders the header close icon and an Info "Close" button for the same action.
    // Changing the button label (a language switch) makes it register again after the header
    // icon, so its entry becomes the one dispatch uses.
    const onCloseClick = vi.fn()
    const alert = (open: boolean, label: string) => (
      <Alert open={open} closeOnBackdropClick={true} onCloseClick={onCloseClick}>
        <Info
          title="Heads up"
          buttons={[
            { label, type: 'primary', action: { type: 'alert/close' }, onClick: onCloseClick }
          ]}
        />
      </Alert>
    )
    const { rerender } = render(alert(true, 'Close'))
    expect(enabledActions()).toContainEqual({ type: 'alert/close' })

    rerender(alert(false, 'Fermer'))

    expect(enabledActions()).toEqual([])
    expect(dispatchBeaconUiAction({ type: 'alert/close' })).toBe(false)
    expect(onCloseClick).not.toHaveBeenCalled()
  })

  test('alert: a link neither opens nor lets the browser navigate', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const alert = (isOpen: boolean) => (
      <Alert open={isOpen} closeOnBackdropClick={false} onCloseClick={() => undefined}>
        <Info title="Get the app" downloadLink={{ url: 'https://ios.kukai.app', label: 'Kukai' }} />
      </Alert>
    )
    const { container, rerender } = render(alert(true))
    const link = () => container.querySelector('a') as HTMLAnchorElement
    // While open, a modified click keeps the browser's own handling.
    expect(fireEvent.click(link(), { ctrlKey: true })).toBe(true)

    rerender(alert(false))

    // fireEvent returns false when the handler called preventDefault().
    expect(fireEvent.click(link()), 'plain click').toBe(false)
    expect(fireEvent.click(link(), { ctrlKey: true }), 'ctrl click').toBe(false)
    expect(fireEvent.click(link(), { metaKey: true }), 'meta click').toBe(false)
    expect(fireEvent.click(link(), { shiftKey: true }), 'shift click').toBe(false)
    const middle = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
    expect(fireEvent(link(), middle), 'middle click').toBe(false)
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
  })
})
