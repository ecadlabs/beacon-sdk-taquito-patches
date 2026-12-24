import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent
} from 'react'
import {
  actionKey,
  registerBeaconUiAction,
  runBeaconUiRegistration,
  type BeaconUiAction,
  type BeaconUiRegistration
} from './registry'

/**
 * Whether the alert or toast around a control is open. A surface stays mounted with open=false
 * while it fades out; every control inside it is disabled then, whatever its own `enabled` says.
 */
export const BeaconUiSurfaceOpen = createContext(true)

interface ActionOptions {
  /** A disabled control stays listed in the state but ignores dispatches. Default true. */
  enabled?: boolean
  /** Accessible name of the control, exposed in `getBeaconUiState().actions`. */
  label?: string
}

interface BeaconUiHandler {
  /** The `enabled` option, and false inside a closed {@link BeaconUiSurfaceOpen}. */
  enabled: boolean
  /**
   * Run this component's own registration, whatever else on the page registered the same action.
   * DOM handlers call this and not `dispatchBeaconUiAction`: with two copies of beacon-ui on a
   * page, the latest registration can belong to another alert or toast. Pass an action to replace
   * the registered parameters, as a drag does. Returns false when the action is disabled.
   */
  dispatchOwnAction(this: void, action?: BeaconUiAction): boolean
}

/**
 * Register what `action` does while the calling component is mounted. Use directly for input
 * that has no single element, such as Tab inside the alert.
 */
export const useBeaconUiHandler = (
  action: BeaconUiAction,
  run: (action: BeaconUiAction) => unknown,
  options: ActionOptions = {}
): BeaconUiHandler => {
  const { label } = options
  const enabled = useContext(BeaconUiSurfaceOpen) && (options.enabled ?? true)
  const latest = useRef({ action, run })
  useLayoutEffect(() => {
    latest.current = { action, run }
  })
  const own = useRef<BeaconUiRegistration | undefined>(undefined)
  const key = actionKey(action)
  useLayoutEffect(() => {
    const registration: BeaconUiRegistration = {
      action: latest.current.action,
      label,
      enabled,
      run: (dispatched) => latest.current.run(dispatched)
    }
    own.current = registration
    const unregister = registerBeaconUiAction(registration)

    return () => {
      own.current = undefined
      unregister()
    }
  }, [key, label, enabled])
  const dispatchOwnAction = useCallback(
    (dispatched: BeaconUiAction = latest.current.action) =>
      runBeaconUiRegistration(own.current, dispatched),
    []
  )

  return { enabled, dispatchOwnAction }
}

interface NativeButtonProps {
  'data-beacon-action': string
  onClick(): void
}

interface CustomButtonProps extends NativeButtonProps {
  role: 'button'
  tabIndex: number
  'aria-disabled'?: 'true'
  onKeyDown(event: KeyboardEvent): void
}

interface LinkProps {
  'data-beacon-action': string
  onClick(event: MouseEvent): void
  onAuxClick(event: MouseEvent): void
}

interface ElementKinds {
  /** A native `<button>`: the browser already maps Enter and Space to click. */
  button: NativeButtonProps
  /** Any other element: gets role, tab stop and Enter/Space handling. */
  custom: CustomButtonProps
  /**
   * An `<a href>`: plain clicks run the action; modified clicks keep browser behaviour. While the
   * control is disabled, every click and middle click is cancelled.
   */
  link: LinkProps
}

/**
 * Bind a control to an action. The returned props are the only DOM handlers the control gets.
 * They run this control's own registration, and otherwise only cancel the browser's default
 * handling.
 */
export const useBeaconUiAction = <K extends keyof ElementKinds>(
  kind: K,
  action: BeaconUiAction,
  run: (action: BeaconUiAction) => unknown,
  options: ActionOptions = {}
): ElementKinds[K] => {
  const { enabled, dispatchOwnAction } = useBeaconUiHandler(action, run, options)
  const dataAttr = actionKey(action)
  const kinds: { [P in keyof ElementKinds]: () => ElementKinds[P] } = {
    button: () => ({
      'data-beacon-action': dataAttr,
      onClick: () => {
        dispatchOwnAction()
      }
    }),
    custom: () => ({
      'data-beacon-action': dataAttr,
      role: 'button',
      tabIndex: enabled ? 0 : -1,
      'aria-disabled': enabled ? undefined : 'true',
      onClick: () => {
        dispatchOwnAction()
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          dispatchOwnAction()
        }
      }
    }),
    link: () => ({
      'data-beacon-action': dataAttr,
      onClick: (event: MouseEvent) => {
        // A disabled link must not fall back to the browser's own navigation either.
        if (!enabled) {
          event.preventDefault()

          return
        }
        const modified =
          event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
        if (!modified && dispatchOwnAction()) {
          event.preventDefault()
        }
      },
      // A middle click fires auxclick, not click, and opens the link in a new tab.
      onAuxClick: (event: MouseEvent) => {
        if (!enabled) {
          event.preventDefault()
        }
      }
    })
  }

  return kinds[kind]()
}
