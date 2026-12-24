import {
  dispatchBeaconUiAction,
  getBeaconUiState,
  registerBeaconUiAction,
  subscribeBeaconUiState
} from '../../src/actions/registry'

describe('beacon UI action registry', () => {
  test('dispatch reaches only an enabled control that is on screen', () => {
    const run = vi.fn()
    expect(dispatchBeaconUiAction({ type: 'qr/copy' })).toBe(false)

    const disabled = registerBeaconUiAction({ action: { type: 'qr/copy' }, enabled: false, run })
    expect(dispatchBeaconUiAction({ type: 'qr/copy' })).toBe(false)
    disabled()

    const enabled = registerBeaconUiAction({ action: { type: 'qr/copy' }, enabled: true, run })
    expect(dispatchBeaconUiAction({ type: 'qr/copy' })).toBe(true)
    expect(run).toHaveBeenCalledExactlyOnceWith({ type: 'qr/copy' })
    enabled()
    expect(dispatchBeaconUiAction({ type: 'qr/copy' })).toBe(false)
  })

  test('parameters select the control, and the newest registration wins', () => {
    const older = vi.fn()
    const newer = vi.fn()
    const other = vi.fn()
    const offs = [
      registerBeaconUiAction({
        action: { type: 'pairing/selectWallet', walletId: 'a' },
        enabled: true,
        run: older
      }),
      registerBeaconUiAction({
        action: { type: 'pairing/selectWallet', walletId: 'a' },
        enabled: true,
        run: newer
      }),
      registerBeaconUiAction({
        action: { type: 'pairing/selectWallet', walletId: 'b' },
        enabled: true,
        run: other
      })
    ]
    dispatchBeaconUiAction({ type: 'pairing/selectWallet', walletId: 'a' })
    expect(newer).toHaveBeenCalledOnce()
    expect(older).not.toHaveBeenCalled()
    expect(other).not.toHaveBeenCalled()
    expect(dispatchBeaconUiAction({ type: 'pairing/selectWallet', walletId: 'c' })).toBe(false)
    offs.forEach((off) => off())
  })

  test('free coordinates reach the single toast/move control', () => {
    const run = vi.fn()
    const off = registerBeaconUiAction({
      action: { type: 'toast/move', x: 0, y: 0 },
      enabled: true,
      run
    })
    expect(dispatchBeaconUiAction({ type: 'toast/move', x: 12, y: -4 })).toBe(true)
    expect(run).toHaveBeenCalledWith({ type: 'toast/move', x: 12, y: -4 })
    off()
  })

  test('state lists controls with labels and notifies subscribers', () => {
    const seen: string[][] = []
    const unsubscribe = subscribeBeaconUiState((state) =>
      seen.push(state.actions.map((entry) => `${entry.action.type}:${entry.label}`))
    )
    const off = registerBeaconUiAction({
      action: { type: 'alert/close' },
      label: 'Close',
      enabled: true,
      run: vi.fn()
    })
    expect(getBeaconUiState().actions).toEqual([
      { action: { type: 'alert/close' }, label: 'Close', enabled: true }
    ])
    off()
    unsubscribe()
    expect(seen).toEqual([['alert/close:Close'], []])
    expect(getBeaconUiState().actions).toEqual([])
  })

  test('one caller cannot change the state another caller reads', () => {
    const action = { type: 'pairing/selectWallet' as const, walletId: 'a' }
    const off = registerBeaconUiAction({ action, label: 'A', enabled: true, run: vi.fn() })
    const first = getBeaconUiState()

    expect(() => {
      first.alert = { open: true }
    }).toThrow(TypeError)
    expect(() => {
      first.actions = []
    }).toThrow(TypeError)
    expect(() => {
      first.alert.open = true
    }).toThrow(TypeError)
    expect(() => {
      first.actions.pop()
    }).toThrow(TypeError)
    expect(() => {
      first.actions[0]!.enabled = false
    }).toThrow(TypeError)
    expect(() => {
      Object.assign(first.actions[0]!.action, { walletId: 'b' })
    }).toThrow(TypeError)

    expect(getBeaconUiState()).toEqual({
      alert: { open: false },
      toast: { open: false },
      actions: [
        { action: { type: 'pairing/selectWallet', walletId: 'a' }, label: 'A', enabled: true }
      ]
    })
    // The registered action object stays the caller's own.
    expect(Object.isFrozen(action)).toBe(false)
    off()
  })

  test('a throwing control is reported, not rethrown into the DOM handler', () => {
    const off = registerBeaconUiAction({
      action: { type: 'toast/close' },
      enabled: true,
      run: () => {
        throw new Error('boom')
      }
    })
    expect(() => dispatchBeaconUiAction({ type: 'toast/close' })).not.toThrow()
    off()
  })
})
