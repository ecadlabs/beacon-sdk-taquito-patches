# Built-in notifications

Set uiOptions.enableToasts to false when your dApp presents request progress and results itself.

```ts
const client = new DAppClient({
  name: 'My dApp',
  uiOptions: { enableToasts: false }
})
```

This suppresses built-in prepare, sent, acknowledgement, success, error and late-response toasts, including proof-of-event and blockchain requests. Request results, errors and event subscriptions still work.

Pairing screens and modal error alerts stay enabled. Pairing completion and hideUI still close the appropriate UI. Explicit eventHandlers take precedence, so your handler may still display its own toast.

The default is true. Each client keeps its own setting. The option is read when the client is constructed.

disableDefaultEvents still disables all built-in handlers, including pairing and modal alerts. Explicit eventHandlers continue to run with that option too.

## Alert and toast actions

`@ecadlabs/beacon-ui` exports an API that performs the actions a person can take in the built-in alert and toast. `@ecadlabs/beacon-dapp` re-exports everything from `@ecadlabs/beacon-ui`, so the same functions and types are public there too.

```ts
import { dispatchBeaconUiAction, getBeaconUiState } from '@ecadlabs/beacon-dapp'

if (getBeaconUiState().alert.open) {
  dispatchBeaconUiAction({ type: 'alert/close' })
}
```

- `dispatchBeaconUiAction(action)` runs the action as the matching click or key press would. It returns `false` and does nothing when no enabled control for the action is on screen. When several alerts or toasts on the page offer the same action, for example from two bundled copies of Beacon, the enabled one that registered last runs it. A click or key press always acts on the alert or toast it happens in.
- `getBeaconUiState()` reports whether the alert or toast is open, the pairing screen, the selected wallet, and every control on screen with its accessible name and whether it is enabled. All callers share one frozen snapshot until the next change.
- `subscribeBeaconUiState(listener)` calls the listener with a new snapshot after every change and returns an unsubscribe function.
- `BeaconUiAction` is the union of the 21 action types; `BEACON_UI_ACTION_TYPES` lists them.
