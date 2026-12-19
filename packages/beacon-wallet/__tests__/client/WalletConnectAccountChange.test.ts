import { LocalStorage, Serializer, getSenderId } from '@ecadlabs/beacon-core'
import {
  BeaconMessageType,
  NetworkType,
  PermissionScope,
  type PermissionRequestOutput
} from '@ecadlabs/beacon-types'
import { getAddressFromPublicKey, prefixPublicKey } from '@ecadlabs/beacon-utils'
import type { SessionTypes } from '@walletconnect/types'
import { isConformingNamespaces, isValidNamespaces } from '@walletconnect/utils'
import { WalletClient } from '../../src/client/WalletClient'
import { WalletConnectPairingRequiredError } from '../../src/transports/WalletConnectPairingRequiredError'
import type { WalletRequestOutputMessage } from '../../src/types/WalletRequestOutputMessage'
import { WalletConnectCommunicationClient } from '../../../beacon-transport-walletconnect/src/communication-client/WalletConnectCommunicationClient'
import {
  mockRemote,
  mockHandlers,
  resetWire,
  installLocalChannel
} from '../../../beacon-transport-walletconnect/__tests__/helpers/controlled-sign-client'

const dappPublicKey = '11'.repeat(32)
const oldPublicKey = 'edpkuSLWfVU1Vq7Jg9FucPyKmma6otcMHac9zG4oU1KMHSTBpJuGQ2'
const newPublicKey = prefixPublicKey('22'.repeat(32))
type Handler = (event: unknown) => void | Promise<void>
let handlers: Map<string, Set<Handler>>
let walletSession: SessionTypes.Struct
// The dApp requires all three methods on mainnet, as the Beacon dApp adapter does.
const requiredNamespaces = {
  tezos: {
    chains: ['tezos:mainnet'],
    methods: ['tezos_getAccounts', 'tezos_send', 'tezos_sign'],
    events: ['accountsChanged']
  }
}

// The wallet SignClient hands approvals and namespace updates to the dApp's controlled SignClient.
const walletWire = {
  on(name: string, handler: Handler) {
    const list = handlers.get(name) ?? new Set<Handler>()
    list.add(handler)
    handlers.set(name, list)
  },
  off(name: string, handler: Handler) {
    handlers.get(name)?.delete(handler)
  },
  session: { get: () => walletSession, getAll: () => [walletSession] },
  approve: vi.fn(async ({ namespaces, sessionProperties }) => {
    walletSession = {
      ...mockRemote.session.get(),
      namespaces,
      sessionProperties,
      requiredNamespaces,
      peer: { ...mockRemote.session.get().peer, publicKey: dappPublicKey }
    }
    Object.assign(mockRemote.session.get(), { namespaces, sessionProperties })
    return { topic: 'current', acknowledged: async () => walletSession }
  }),
  reject: vi.fn(async () => {}),
  pair: vi.fn(async () => {}),
  respond: vi.fn(async () => {}),
  emit: vi.fn(async () => {}),
  update: vi.fn(async ({ namespaces }: { namespaces: SessionTypes.Namespaces }) => {
    // The checks sign-client's update() runs before it publishes anything.
    const error =
      isValidNamespaces(namespaces, 'update()') ??
      isConformingNamespaces(walletSession.requiredNamespaces, namespaces, 'update()')
    if (error) {
      throw new Error(error.message)
    }

    return {
      acknowledged: async () => {
        walletSession.namespaces = namespaces
        mockRemote.session.get().namespaces = namespaces
        mockHandlers.get('session_update')?.({ topic: 'current', params: { namespaces } })
      }
    }
  }),
  disconnect: vi.fn(async () => {}),
  core: {
    relayer: { transportOpen: vi.fn(async () => {}), transportClose: vi.fn(async () => {}) },
    crypto: { keychain: { has: () => true } }
  }
}

// esbuild does not inline const enums from built dependencies. Load the source enum.
vi.mock('@ecadlabs/beacon-core', async (original) => ({
  ...(await original<typeof import('@ecadlabs/beacon-core')>()),
  ...(await vi.importActual<
    typeof import('../../../beacon-core/src/transports/clients/ClientEvents')
  >('../../../beacon-core/src/transports/clients/ClientEvents'))
}))
vi.mock('@walletconnect/sign-client', () => ({ default: { init: async () => mockRemote } }))
vi.mock('@ecadlabs/beacon-transport-walletconnect', async (original) => ({
  ...(await original<typeof import('@ecadlabs/beacon-transport-walletconnect')>()),
  initWalletConnectSignClient: async () => walletWire
}))

describe('WalletConnect account change across the wallet and dApp adapters', () => {
  installLocalChannel()
  const serializer = new Serializer()
  let wallet: WalletClient
  let dapp: WalletConnectCommunicationClient
  let responses: Array<Record<string, unknown>>

  beforeEach(async () => {
    localStorage.clear()
    vi.clearAllMocks()
    resetWire()
    handlers = new Map()
    wallet = new WalletClient({
      name: 'account-change-wallet',
      storage: new LocalStorage(),
      walletConnectOptions: { projectId: 'offline' }
    })
    const requests: WalletRequestOutputMessage[] = []
    await wallet.init()
    await wallet.connect((message) => {
      requests.push(message)
    })
    for (const handler of handlers.get('session_proposal') ?? []) {
      await handler({
        id: 1,
        params: {
          proposer: { publicKey: dappPublicKey, metadata: { name: 'dApp', url: '', icons: [] } },
          requiredNamespaces,
          sessionProperties: { beacon_sdk_version: 'test' }
        }
      })
    }
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    await wallet.respondPermission(requests[0] as PermissionRequestOutput, {
      publicKey: oldPublicKey
    })
    dapp = new WalletConnectCommunicationClient(
      { network: NetworkType.MAINNET, opts: { projectId: 'offline' } },
      async () => true
    )
    responses = []
    await dapp.init()
    await dapp.listenForEncryptedMessage('wallet-key', async (encoded) => {
      responses.push((await serializer.deserialize(encoded)) as unknown as Record<string, unknown>)
    })
  })

  afterEach(async () => {
    await dapp?.close()
    await wallet?.destroy()
    vi.restoreAllMocks()
  })

  it('shows the dApp the account selected through WalletClient.changeAccount', async () => {
    expect(dapp.getAccounts()[0]).toBe(await getAddressFromPublicKey(oldPublicKey))

    await wallet.changeAccount(await getSenderId(dappPublicKey), {
      publicKey: newPublicKey,
      network: { type: NetworkType.MAINNET },
      scopes: [PermissionScope.SIGN, PermissionScope.OPERATION_REQUEST]
    })

    await vi.waitFor(() =>
      expect(responses).toContainEqual(
        expect.objectContaining({
          type: BeaconMessageType.ChangeAccountRequest,
          publicKey: newPublicKey
        })
      )
    )
    expect(dapp.getAccounts()[0]).toBe(await getAddressFromPublicKey(newPublicKey))
    // The update carries the public key, so the dApp does not ask the wallet for it.
    expect(mockRemote.request).not.toHaveBeenCalled()
  })

  it.each([
    [
      'another network',
      NetworkType.GHOSTNET,
      [PermissionScope.SIGN, PermissionScope.OPERATION_REQUEST]
    ],
    ['fewer methods than required', NetworkType.MAINNET, [PermissionScope.OPERATION_REQUEST]]
  ])(
    'keeps the permission and the dApp account when changeAccount asks for %s',
    async (_case, network, scopes) => {
      const oldAddress = await getAddressFromPublicKey(oldPublicKey)
      const permissions = await wallet.getPermissions()
      expect(permissions).toEqual([expect.objectContaining({ address: oldAddress })])

      const error = await wallet
        .changeAccount(await getSenderId(dappPublicKey), {
          publicKey: newPublicKey,
          network: { type: network },
          scopes
        })
        .catch((reason: unknown) => reason)

      expect(error).toBeInstanceOf(WalletConnectPairingRequiredError)
      expect(walletWire.update).not.toHaveBeenCalled()
      expect(await wallet.getPermissions()).toEqual(permissions)
      expect(dapp.getAccounts()[0]).toBe(oldAddress)
    }
  )
})
