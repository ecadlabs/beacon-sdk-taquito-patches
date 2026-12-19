import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent
} from 'react'
import {
  actionKey,
  dispatchBeaconUiAction,
  registerBeaconUiAction,
  type BeaconUiAction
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

/**
 * Register what `action` does while the calling component is mounted. Use directly for input
 * that has no single element, such as Tab inside the alert. Returns whether the action is
 * enabled: the `enabled` option, and false inside a closed {@link BeaconUiSurfaceOpen}.
 */
export const useBeaconUiHandler = (
  action: BeaconUiAction,
  run: (action: BeaconUiAction) => unknown,
  options: ActionOptions = {}
): boolean => {
  const { label } = options
  const enabled = useContext(BeaconUiSurfaceOpen) && (options.enabled ?? true)
  const latest = useRef({ action, run })
  useLayoutEffect(() => {
    latest.current = { action, run }
  })
  const key = actionKey(action)
  useLayoutEffect(
    () =>
      registerBeaconUiAction({
        action: latest.current.action,
        label,
        enabled,
        run: (dispatched) => latest.current.run(dispatched)
      }),
    [key, label, enabled]
  )

  return enabled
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
}

interface ElementKinds {
  /** A native `<button>`: the browser already maps Enter and Space to click. */
  button: NativeButtonProps
  /** Any other element: gets role, tab stop and Enter/Space handling. */
  custom: CustomButtonProps
  /** An `<a href>`: plain clicks dispatch; modified clicks keep browser behaviour. */
  link: LinkProps
}

/**
 * Bind a control to an action. The returned props are the only DOM handlers the control gets,
 * and each of them only dispatches `action`.
 */
export const useBeaconUiAction = <K extends keyof ElementKinds>(
  kind: K,
  action: BeaconUiAction,
  run: (action: BeaconUiAction) => unknown,
  options: ActionOptions = {}
): ElementKinds[K] => {
  const enabled = useBeaconUiHandler(action, run, options)
  const dataAttr = actionKey(action)
  const kinds: { [P in keyof ElementKinds]: () => ElementKinds[P] } = {
    button: () => ({
      'data-beacon-action': dataAttr,
      onClick: () => {
        dispatchBeaconUiAction(action)
      }
    }),
    custom: () => ({
      'data-beacon-action': dataAttr,
      role: 'button',
      tabIndex: enabled ? 0 : -1,
      'aria-disabled': enabled ? undefined : 'true',
      onClick: () => {
        dispatchBeaconUiAction(action)
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          dispatchBeaconUiAction(action)
        }
      }
    }),
    link: () => ({
      'data-beacon-action': dataAttr,
      onClick: (event: MouseEvent) => {
        const modified =
          event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
        if (!modified && dispatchBeaconUiAction(action)) {
          event.preventDefault()
        }
      }
    })
  }

  return kinds[kind]()
}
