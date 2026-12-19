import { act, fireEvent } from '@testing-library/react'
import {
  NetworkType,
  StorageKey,
  type App,
  type DesktopApp,
  type ExtensionApp,
  type WebApp
} from '@ecadlabs/beacon-types'
import {
  BEACON_UI_ACTION_TYPES,
  closeAlert,
  closeToast,
  dispatchBeaconUiAction,
  getBeaconUiState,
  openAlert,
  openToast,
  type BeaconUiAction,
  type BeaconUiActionType
} from '../../src'
import { actionKey } from '../../src/actions/registry'

// A person and a script must reach the same state through the same code path. For every control
// on screen in each scenario, this test performs the action once through the DOM (click, key,
// drag) and once through dispatchBeaconUiAction, each from a fresh start, and compares what an
// observer can see: the published state, the shadow DOM, focus, and side effects.

const ext = vi.hoisted(() => ({ installed: [] as { id: string; name: string }[] }))

vi.mock('../../src/utils/extensions', () => ({
  getAvailableExtensions: () => Promise.resolve(ext.installed)
}))

vi.mock('../../src/ui/alert/wallet-lists', () => {
  const base = { color: '', logo: 'logo.png' }
  const desktopList: DesktopApp[] = [
    {
      ...base,
      key: 'multi_desktop',
      name: 'Multi Desktop',
      shortName: 'Multi',
      deepLink: 'multi://',
      downloadLink: 'https://multi.example/download'
    }
  ]
  const extensionList: ExtensionApp[] = [
    {
      ...base,
      key: 'multi_chrome',
      id: 'multi-extension-id',
      name: 'Multi Chrome',
      shortName: 'Multi',
      link: 'https://multi.example/extension'
    }
  ]
  const webList: WebApp[] = [
    {
      ...base,
      key: 'multi_web',
      name: 'Multi Web',
      shortName: 'Multi',
      links: { mainnet: 'https://multi.example/web' }
    },
    {
      ...base,
      key: 'kukai_web',
      name: 'Kukai Web',
      shortName: 'Kukai',
      supportedInteractionStandards: ['wallet_connect'],
      links: { mainnet: 'https://kukai.example' }
    }
  ]
  const ios = (key: string, shortName: string, wc = false): App => ({
    ...base,
    key,
    name: `${shortName} Mobile`,
    shortName,
    universalLink: `https://${key}.example/`,
    deepLink: `${key}://`,
    supportedInteractionStandards: wc ? ['wallet_connect'] : ['beacon']
  })
  const iOSList: App[] = [
    ios('kukai_ios', 'Kukai', true),
    ios('wcwallet_ios', 'WcWallet', true),
    ios('alpha_ios', 'Alpha'),
    ios('bravo_ios', 'Bravo'),
    ios('charlie_ios', 'Charlie'),
    ios('delta_ios', 'Delta')
  ]

  return { desktopList, extensionList, webList, iOSList }
})

const DESKTOP_UA = navigator.userAgent
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
const GOOD_WC_URI = `wc:topic@2?relay-protocol=irn&symKey=${'a'.repeat(64)}`

const effects: unknown[][] = []
const record =
  (name: string) =>
  (...args: unknown[]) => {
    effects.push([name, ...args])
  }

const setDevice = (mobile: boolean) => {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    get: () => (mobile ? IPHONE_UA : DESKTOP_UA)
  })
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: mobile ? 375 : 1280
  })
}

const pairing = (wcUri: string) => ({
  title: 'Connect',
  featuredWallets: ['multi', 'wcwallet', 'kukai'],
  closeButtonCallback: record('closeButtonCallback'),
  pairingPayload: {
    p2pSyncCode: Promise.resolve('p2p-code'),
    postmessageSyncCode: Promise.resolve('postmessage-code'),
    walletConnectSyncCode: Promise.resolve(wcUri),
    networkType: NetworkType.MAINNET
  }
})

const settle = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
  })
}

const run = async (action: BeaconUiAction) => {
  await act(async () => {
    expect(
      dispatchBeaconUiAction(action),
      `${actionKey(action)} not available: ${JSON.stringify(getBeaconUiState())}`
    ).toBe(true)
  })
  await settle()
}

/** Run a public call the way a host app would, then let React and promises settle. */
const step = async (fn: () => void) => {
  await act(async () => {
    fn()
  })
  await settle()
}

interface Scenario {
  name: string
  mobile?: boolean
  extensions?: { id: string; name: string }[]
  setup(): Promise<void>
}

const scenarios: Scenario[] = [
  {
    name: 'info alert',
    setup: async () => {
      await step(() =>
        openAlert({
          title: 'Heads up',
          body: 'Body',
          closeButtonCallback: record('closeButtonCallback')
        })
      )
    }
  },
  { name: 'pairing: top wallets', setup: () => step(() => openAlert(pairing(GOOD_WC_URI))) },
  {
    name: 'pairing: more wallets',
    setup: async () => {
      await step(() => openAlert(pairing(GOOD_WC_URI)))
      await run({ type: 'alert/toggleMore' })
    }
  },
  {
    name: 'pairing: QR choice',
    setup: async () => {
      await step(() => openAlert(pairing(GOOD_WC_URI)))
      await run({ type: 'alert/toggleMore' })
      await run({ type: 'pairing/showQrChoice' })
    }
  },
  {
    name: 'pairing: Beacon QR',
    setup: async () => {
      await step(() => openAlert(pairing(GOOD_WC_URI)))
      await run({ type: 'alert/toggleMore' })
      await run({ type: 'pairing/showQrChoice' })
      await run({ type: 'pairing/selectQrKind', kind: 'p2p' })
    }
  },
  {
    name: 'pairing: install, extension missing',
    setup: async () => {
      await step(() => openAlert(pairing(GOOD_WC_URI)))
      await run({ type: 'pairing/selectWallet', walletId: 'multi_desktop' })
    }
  },
  {
    name: 'pairing: install, extension present',
    // A detected extension hides the desktop entry of the same name, so the tile id changes.
    extensions: [{ id: 'multi-extension-id', name: 'Multi Desktop' }],
    setup: async () => {
      await step(() => openAlert(pairing(GOOD_WC_URI)))
      await run({ type: 'pairing/selectWallet', walletId: 'multi-extension-id' })
    }
  },
  {
    name: 'pairing: WalletConnect failure',
    setup: async () => {
      await step(() => openAlert(pairing('wc:no-sym-key')))
      await run({ type: 'pairing/selectWallet', walletId: 'wcwallet_ios' })
    }
  },
  {
    name: 'mobile: top wallets',
    mobile: true,
    setup: () => step(() => openAlert(pairing(GOOD_WC_URI)))
  },
  {
    name: 'mobile: all wallets',
    mobile: true,
    setup: async () => {
      await step(() => openAlert(pairing(GOOD_WC_URI)))
      await run({ type: 'pairing/showAllWallets' })
    }
  },
  {
    name: 'mobile: install',
    mobile: true,
    setup: async () => {
      await step(() => openAlert(pairing(GOOD_WC_URI)))
      await run({ type: 'pairing/selectWallet', walletId: 'kukai_ios' })
    }
  },
  {
    name: 'toast',
    setup: async () => {
      await step(() =>
        openToast({
          body: 'Request sent',
          state: 'finished',
          walletInfo: { name: 'Multi' },
          actions: [
            { text: 'Problem?', isBold: true },
            { text: 'Retry', actionText: 'Reset', actionCallback: async () => record('reset')() }
          ],
          openWalletAction: async () => record('openWallet')()
        })
      )
    }
  }
]

const hosts = () =>
  ['beacon-alert', 'beacon-toast'].flatMap((tag) => {
    const root = document.querySelector(tag)?.shadowRoot

    return root ? [root] : []
  })

const query = (selector: string): HTMLElement[] =>
  hosts().flatMap((root) => Array.from(root.querySelectorAll<HTMLElement>(selector)))

const observe = () => {
  const focused = hosts()
    .map((root) => root.activeElement)
    .find((el): el is HTMLElement => el instanceof HTMLElement)

  return {
    state: getBeaconUiState(),
    effects: [...effects],
    storage: localStorage.getItem(StorageKey.LAST_SELECTED_WALLET),
    focus: focused ? (focused.getAttribute('data-beacon-action') ?? focused.className) : null,
    // React useId values count mounts, which differ between runs, not between paths.
    dom: hosts().map((root) => root.innerHTML.replace(/_r_[0-9a-z]+_/g, '_r_'))
  }
}

// The alert unmounts 300 ms after closing; its controls stay registered (disabled) until then.
const closeAll = async () => {
  await act(async () => {
    closeAlert()
    closeToast()
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400)
  })
}

const start = async (scenario: Scenario) => {
  await closeAll()
  expect(getBeaconUiState().actions, 'previous run left controls registered').toEqual([])
  effects.length = 0
  localStorage.clear()
  ext.installed = scenario.extensions ?? []
  setDevice(Boolean(scenario.mobile))
  await scenario.setup()
  await settle()
}

type Trigger = { label: string; fire(): void }

/** Every way a person can perform `action` in the current DOM. */
const domTriggers = (action: BeaconUiAction): Trigger[] => {
  const dialog = () => query('[role="dialog"]')[0]
  switch (action.type) {
    case 'alert/moveFocus':
      return [
        {
          label: 'Tab',
          fire: () =>
            fireEvent.keyDown(dialog(), { key: 'Tab', shiftKey: action.direction === 'previous' })
        }
      ]
    case 'toast/move':
      return [
        {
          label: 'mouse drag',
          fire: () => {
            fireEvent.mouseDown(query('[role="status"]')[0], { clientX: 100, clientY: 100 })
            fireEvent.mouseMove(document, { clientX: 100 + action.x, clientY: 100 + action.y })
            fireEvent.mouseUp(document)
          }
        }
      ]
    default:
  }
  const elements = query(`[data-beacon-action="${CSS.escape(actionKey(action))}"]`)
  const triggers: Trigger[] = elements.flatMap((el, index) => {
    const custom = el.getAttribute('role') === 'button' && el.tagName !== 'BUTTON'
    const click = {
      label: `click #${index} <${el.tagName.toLowerCase()}>`,
      fire: () => fireEvent.click(el)
    }

    return custom
      ? [
          click,
          { label: `Enter #${index}`, fire: () => fireEvent.keyDown(el, { key: 'Enter' }) },
          { label: `Space #${index}`, fire: () => fireEvent.keyDown(el, { key: ' ' }) }
        ]
      : [click]
  })
  if (action.type === 'alert/close') {
    triggers.push(
      { label: 'Escape', fire: () => fireEvent.keyDown(dialog(), { key: 'Escape' }) },
      { label: 'backdrop', fire: () => fireEvent.click(query('.alert-wrapper-show')[0]) }
    )
  }

  return triggers
}

/** Parameters for actions that take free input instead of naming a rendered control. */
const concrete = (action: BeaconUiAction): BeaconUiAction =>
  action.type === 'toast/move' ? { type: 'toast/move', x: 30, y: 40 } : action

const covered = new Set<BeaconUiActionType>()
const comparisons: string[] = []

describe('every UI action is the same through the DOM and through dispatchBeaconUiAction', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(window, 'open').mockImplementation((...args) => {
      record('window.open')(...args)

      return null
    })
    vi.spyOn(window, 'postMessage').mockImplementation((message) => {
      if (typeof message === 'object' && message !== null && 'targetId' in message) {
        record('postMessage')(message)
      }
    })
    // Deep links click a detached anchor; jsdom cannot navigate, so record the target instead.
    vi.spyOn(HTMLAnchorElement.prototype, 'dispatchEvent').mockImplementation(function (
      this: HTMLAnchorElement,
      event: Event
    ) {
      if (this.isConnected) {
        return EventTarget.prototype.dispatchEvent.call(this, event)
      }
      record('anchor click')(this.getAttribute('href'))

      return true
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (text: string) => Promise.resolve(record('clipboard')(text)) }
    })
  })

  afterEach(async () => {
    await closeAll()
    vi.useRealTimers()
    vi.restoreAllMocks()
    setDevice(false)
  })

  test.each(scenarios.map((scenario) => [scenario.name, scenario] as const))(
    '%s',
    async (_name, scenario) => {
      await start(scenario)
      const plan = getBeaconUiState()
        .actions.filter((entry) => entry.enabled)
        .map((entry) => {
          const action = concrete(entry.action)

          return { action, labels: domTriggers(action).map((trigger) => trigger.label) }
        })
      expect(plan.length).toBeGreaterThan(0)

      for (const { action, labels } of plan) {
        expect(labels.length, `${actionKey(action)} has no DOM control`).toBeGreaterThan(0)
        await start(scenario)
        await run(action)
        const viaApi = observe()

        for (const label of labels) {
          await start(scenario)
          await act(async () => {
            domTriggers(action)
              .find((candidate) => candidate.label === label)
              ?.fire()
          })
          await settle()
          expect(observe(), `${actionKey(action)} via ${label}`).toEqual(viaApi)
          comparisons.push(`${scenario.name} | ${actionKey(action)} | ${label}`)
        }
        covered.add(action.type)
      }
    },
    60_000
  )

  test('every control is reachable by keyboard', { timeout: 60_000 }, async () => {
    for (const scenario of scenarios) {
      await start(scenario)
      for (const el of query('[data-beacon-action]')) {
        const native = el.tagName === 'BUTTON' || (el.tagName === 'A' && el.hasAttribute('href'))
        const custom = el.getAttribute('role') === 'button' && el.tabIndex === 0
        const disabled = el.getAttribute('aria-disabled') === 'true'
        expect(
          native || custom || disabled,
          `${scenario.name}: ${el.getAttribute('data-beacon-action')} is not focusable`
        ).toBe(true)
      }
    }
  })

  test('no control accepts a dispatch while the alert fades out', { timeout: 60_000 }, async () => {
    // closeToast unmounts the toast at once; only the alert keeps its controls for 300 ms.
    for (const scenario of scenarios.filter((candidate) => candidate.name !== 'toast')) {
      await start(scenario)
      const available = getBeaconUiState()
        .actions.filter((entry) => entry.enabled)
        .map((entry) => concrete(entry.action))
      await act(async () => {
        closeAlert()
      })
      effects.length = 0

      const listed = getBeaconUiState().actions
      expect(listed.length, `${scenario.name}: alert already unmounted`).toBeGreaterThan(0)
      expect(
        listed.filter((entry) => entry.enabled).map((entry) => actionKey(entry.action)),
        scenario.name
      ).toEqual([])
      for (const action of available) {
        await act(async () => {
          expect(dispatchBeaconUiAction(action), `${scenario.name}: ${actionKey(action)}`).toBe(
            false
          )
        })
      }
      await settle()
      expect(effects, scenario.name).toEqual([])
    }
  })

  test('the scenarios exercise every action type', () => {
    if (process.env.BEACON_UI_PARITY_REPORT) {
      console.info(`parity comparisons: ${comparisons.length}\n${comparisons.join('\n')}`)
    }
    expect([...covered].sort()).toEqual([...BEACON_UI_ACTION_TYPES].sort())
  })
})
