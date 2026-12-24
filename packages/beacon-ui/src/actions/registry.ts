import { runUICallback } from '../utils/callback'

/**
 * Everything a person can do in the Beacon alert and toast, as data.
 *
 * Each control registers one of these with the function that performs it. A DOM event runs the
 * registration of its own control; {@link dispatchBeaconUiAction} finds a registration by action
 * and runs it the same way, so a host app, an assistive tool or a test takes the same code path.
 */
export type BeaconUiAction =
  | { type: 'alert/close' }
  | { type: 'alert/back' }
  | { type: 'alert/toggleMore' }
  | { type: 'alert/moveFocus'; direction: 'next' | 'previous' }
  | { type: 'pairing/selectWallet'; walletId: string }
  | { type: 'pairing/showAllWallets' }
  | { type: 'pairing/showQrChoice' }
  | { type: 'pairing/selectQrKind'; kind: 'p2p' | 'walletconnect' }
  | { type: 'pairing/openWeb' }
  | { type: 'pairing/connectExtension' }
  | { type: 'pairing/installExtension' }
  | { type: 'pairing/openDesktop' }
  | { type: 'pairing/downloadDesktop' }
  | { type: 'pairing/openMobileApp' }
  | { type: 'pairing/showMobileQr' }
  | { type: 'qr/copy' }
  | { type: 'link/open'; href: string }
  | { type: 'toast/close' }
  | { type: 'toast/openWallet' }
  | { type: 'toast/runAction'; index: number }
  | { type: 'toast/move'; x: number; y: number }

export type BeaconUiActionType = BeaconUiAction['type']

/** Every action type, for exhaustiveness checks in tests and tools. */
export const BEACON_UI_ACTION_TYPES: readonly BeaconUiActionType[] = [
  'alert/close',
  'alert/back',
  'alert/toggleMore',
  'alert/moveFocus',
  'pairing/selectWallet',
  'pairing/showAllWallets',
  'pairing/showQrChoice',
  'pairing/selectQrKind',
  'pairing/openWeb',
  'pairing/connectExtension',
  'pairing/installExtension',
  'pairing/openDesktop',
  'pairing/downloadDesktop',
  'pairing/openMobileApp',
  'pairing/showMobileQr',
  'qr/copy',
  'link/open',
  'toast/close',
  'toast/openWallet',
  'toast/runAction',
  'toast/move'
]

/** An action a person could take right now, and the name a screen reader announces for it. */
export interface BeaconUiActionEntry {
  action: BeaconUiAction
  label?: string
  enabled: boolean
}

export interface BeaconUiState {
  alert: {
    open: boolean
    kind?: 'info' | 'pairing'
    title?: string
    body?: string
    /** Pairing alert screen. */
    view?: 'top-wallets' | 'wallets' | 'install' | 'qr'
    loading?: boolean
    selectedWalletId?: string
  }
  toast: {
    open: boolean
    body?: string
    state?: 'prepare' | 'loading' | 'acknowledge' | 'finished'
  }
  /**
   * Controls currently rendered, sorted by action key. `toast/move` is listed once with
   * placeholder coordinates; dispatch it with any `x` and `y`.
   */
  actions: BeaconUiActionEntry[]
}

export interface BeaconUiRegistration {
  action: BeaconUiAction
  label?: string
  enabled: boolean
  run(action: BeaconUiAction): unknown
}

/** Actions whose parameters are free input rather than a choice between rendered controls. */
const FREE_PARAMS: ReadonlySet<BeaconUiActionType> = new Set(['toast/move'])

export const actionKey = (action: BeaconUiAction): string => {
  if (FREE_PARAMS.has(action.type)) {
    return action.type
  }
  const params = Object.entries(action)
    .filter(([name]) => name !== 'type')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`)

  return params.length ? `${action.type}?${params.join('&')}` : action.type
}

interface SharedState {
  registrations: Map<string, BeaconUiRegistration[]>
  slices: Pick<BeaconUiState, 'alert' | 'toast'>
  listeners: Set<(state: BeaconUiState) => void>
  snapshot?: BeaconUiState
}

// Shared through globalThis so a host app importing beacon-ui and the copy bundled in
// beacon-dapp see one registry, like the color mode store.
const STATE_SYMBOL = Symbol.for('@ecadlabs/beacon-ui/actions')

const shared = (): SharedState => {
  const host = globalThis as Record<symbol, SharedState | undefined>
  host[STATE_SYMBOL] ??= {
    registrations: new Map(),
    slices: { alert: { open: false }, toast: { open: false } },
    listeners: new Set()
  }

  return host[STATE_SYMBOL]
}

// The latest enabled control. A disabled one, for example on an alert that is fading out, must not
// hide an enabled one on another surface.
const current = (key: string): BeaconUiRegistration | undefined => {
  const newestFirst = [...(shared().registrations.get(key) ?? [])].reverse()

  return newestFirst.find(({ enabled }) => enabled) ?? newestFirst[0]
}

/**
 * What a person would see: open surfaces and the controls they can use.
 *
 * Every caller and subscriber gets the same snapshot until the next change, so it is frozen,
 * nested objects included.
 */
export const getBeaconUiState = (): BeaconUiState => {
  const state = shared()
  if (!state.snapshot) {
    const actions: BeaconUiActionEntry[] = []
    Array.from(state.registrations.keys())
      .sort()
      .forEach((key) => {
        const top = current(key)
        if (top) {
          actions.push(
            Object.freeze({
              action: Object.freeze({ ...top.action }),
              label: top.label,
              enabled: top.enabled
            })
          )
        }
      })
    state.snapshot = Object.freeze({
      alert: Object.freeze({ ...state.slices.alert }),
      toast: Object.freeze({ ...state.slices.toast }),
      actions: Object.freeze(actions) as BeaconUiActionEntry[]
    })
  }

  return state.snapshot
}

const notify = (): void => {
  const state = shared()
  state.snapshot = undefined
  if (state.listeners.size === 0) {
    return
  }
  const snapshot = getBeaconUiState()
  for (const listener of Array.from(state.listeners)) {
    runUICallback(() => listener(snapshot), 'BeaconUiState', 'listener')
  }
}

/**
 * Register what an action does while its control is on screen. For
 * {@link dispatchBeaconUiAction} the latest enabled registration for an action key wins; the
 * returned function removes it.
 */
export const registerBeaconUiAction = (registration: BeaconUiRegistration): (() => void) => {
  const { registrations } = shared()
  const key = actionKey(registration.action)
  const stack = registrations.get(key) ?? []
  stack.push(registration)
  registrations.set(key, stack)
  notify()

  return () => {
    const latest = registrations.get(key)
    const index = latest?.indexOf(registration) ?? -1
    if (!latest || index < 0) {
      return
    }
    latest.splice(index, 1)
    if (latest.length === 0) {
      registrations.delete(key)
    }
    notify()
  }
}

/**
 * Run one registration: the shared path of DOM events and {@link dispatchBeaconUiAction}. Returns
 * false, and does nothing, when the control is disabled or gone.
 */
export const runBeaconUiRegistration = (
  registration: BeaconUiRegistration | undefined,
  action: BeaconUiAction
): boolean => {
  if (!registration?.enabled) {
    return false
  }
  runUICallback(() => registration.run(action), 'BeaconUi', action.type)

  return true
}

/**
 * Perform a UI action exactly as the matching click or key press would. When several controls on
 * the page offer the same action, for example toasts from two copies of beacon-ui, the enabled one
 * that registered last runs. A click always runs the clicked control.
 *
 * Returns false, and does nothing, when no enabled control for the action is on screen; a
 * person could not have triggered it either. The action runs synchronously, so browser
 * user-activation (needed to open wallet tabs) carries over from a DOM event.
 */
export const dispatchBeaconUiAction = (action: BeaconUiAction): boolean =>
  runBeaconUiRegistration(current(actionKey(action)), action)

export const publishBeaconUiState = (slice: Partial<Pick<BeaconUiState, 'alert' | 'toast'>>) => {
  const state = shared()
  state.slices = { ...state.slices, ...slice }
  notify()
}

/** Call `listener` with a fresh snapshot after every change. Returns an unsubscribe function. */
export const subscribeBeaconUiState = (listener: (state: BeaconUiState) => void): (() => void) => {
  const { listeners } = shared()
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}
