import { LocalStorage, Serializer, getSenderId } from '@ecadlabs/beacon-core'
import {
  BeaconMessageType,
  NetworkType,
  PermissionScope,
  type PermissionRequestOutput,
  type StorageKey,
  type StorageKeyReturnType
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
const thirdPublicKey = prefixPublicKey('33'.repeat(32))
type Handler = (event: unknown) => void | Promise<void>
let handlers: Map<string, Set<Handler>>
let walletSession: SessionTypes.Struct | undefined
// How the relay treats the next session update: it reaches the dApp at once, it waits for a dApp
// that is offline, or the relay does not take it.
let relay: 'delivers' | 'holds' | 'refuses'
let deliverHeldUpdate: () => void
// Runs while sign-client waits for the relay to confirm a published update.
let whilePublishing: () => void | Promise<void>
// Undefined once the session is gone.
const sessions = () => (walletSession ? [walletSession] : [])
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
  session: { get: () => walletSession, getAll: sessions },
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
    // sign-client checks its relay connection before it looks at the session.
    await new Promise<void>((resolve) => setTimeout(resolve))
    if (!walletSession) {
      throw new Error('No matching key. session topic does not exist')
    }
    const error =
      isValidNamespaces(namespaces, 'update()') ??
      isConformingNamespaces(walletSession.requiredNamespaces, namespaces, 'update()')
    if (error) {
      throw new Error(error.message)
    }

    const deliver = () => {
      mockRemote.session.get().namespaces = namespaces
      mockHandlers.get('session_update')?.({ topic: 'current', params: { namespaces } })
    }
    // sign-client stores the new namespaces before it publishes. A refused message does not reject
    // update(): sign-client logs it and restores the namespaces it found when update() started.
    const found = walletSession.namespaces
    walletSession = { ...walletSession, namespaces }
    await whilePublishing()
    if (relay === 'refuses' && walletSession) {
      walletSession = { ...walletSession, namespaces: found }
    }
    if (relay === 'delivers') {
      deliver()
    } else if (relay === 'holds') {
      deliverHeldUpdate = deliver
    }

    // None of the three settles this in time: sign-client drops an answer or a failure that comes
    // before acknowledged() is called, and an offline dApp does not answer.
    return { acknowledged: () => new Promise<void>(() => {}) }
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

// Each storage call takes a moment, as in a browser extension.
class SlowStorage extends LocalStorage {
  public slow = false
  private async wait(): Promise<void> {
    if (this.slow) {
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
    }
  }
  public override async get<K extends StorageKey>(key: K): Promise<StorageKeyReturnType[K]> {
    await this.wait()
    return super.get(key)
  }
  public override async set<K extends StorageKey>(
    key: K,
    value: StorageKeyReturnType[K]
  ): Promise<void> {
    await this.wait()
    return super.set(key, value)
  }
}

describe('WalletConnect account change across the wallet and dApp adapters', () => {
  installLocalChannel()
  const serializer = new Serializer()
  let wallet: WalletClient
  let dapp: WalletConnectCommunicationClient
  let responses: Array<Record<string, unknown>>
  let storage: SlowStorage

  beforeEach(async () => {
    localStorage.clear()
    vi.clearAllMocks()
    resetWire()
    handlers = new Map()
    relay = 'delivers'
    whilePublishing = () => {}
    storage = new SlowStorage()
    wallet = new WalletClient({
      name: 'account-change-wallet',
      storage,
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
    expect(await wallet.getPermissions()).toEqual([
      expect.objectContaining({ address: await getAddressFromPublicKey(newPublicKey) })
    ])
    // The update carries the public key, so the dApp does not ask the wallet for it.
    expect(mockRemote.request).not.toHaveBeenCalled()
  })

  it('stores the account while the dApp is offline, and the dApp takes it when it returns', async () => {
    const newAddress = await getAddressFromPublicKey(newPublicKey)
    relay = 'holds'

    await wallet.changeAccount(await getSenderId(dappPublicKey), {
      publicKey: newPublicKey,
      network: { type: NetworkType.MAINNET },
      scopes: [PermissionScope.SIGN, PermissionScope.OPERATION_REQUEST]
    })

    expect(await wallet.getPermissions()).toEqual([
      expect.objectContaining({ address: newAddress })
    ])
    expect(dapp.getAccounts()[0]).toBe(await getAddressFromPublicKey(oldPublicKey))
    deliverHeldUpdate()
    expect(dapp.getAccounts()[0]).toBe(newAddress)
  })

  it('keeps the permission and the dApp account when the relay does not take the update', async () => {
    const permissions = await wallet.getPermissions()
    relay = 'refuses'

    await expect(
      wallet.changeAccount(await getSenderId(dappPublicKey), {
        publicKey: newPublicKey,
        network: { type: NetworkType.MAINNET },
        scopes: [PermissionScope.SIGN, PermissionScope.OPERATION_REQUEST]
      })
    ).rejects.toThrow('The relay did not confirm the WalletConnect session update')

    expect(walletWire.update).toHaveBeenCalledTimes(1)
    expect(await wallet.getPermissions()).toEqual(permissions)
    expect(dapp.getAccounts()[0]).toBe(await getAddressFromPublicKey(oldPublicKey))
  })

  const changeAccountTo = async (publicKey: string) =>
    wallet.changeAccount(await getSenderId(dappPublicKey), {
      publicKey,
      network: { type: NetworkType.MAINNET },
      scopes: [PermissionScope.SIGN, PermissionScope.OPERATION_REQUEST]
    })
  // The relay takes a moment to confirm, so a second call can start before the first one ends.
  const slowRelay = () => new Promise<void>((resolve) => setTimeout(resolve, 20))

  it('fails both of two overlapping changes when the relay takes neither', async () => {
    const permissions = await wallet.getPermissions()
    const namespaces = walletSession?.namespaces
    relay = 'refuses'
    whilePublishing = slowRelay

    const results = await Promise.allSettled([
      changeAccountTo(newPublicKey),
      changeAccountTo(thirdPublicKey)
    ])

    expect(results).toEqual([
      expect.objectContaining({ status: 'rejected' }),
      expect.objectContaining({ status: 'rejected' })
    ])
    expect(await wallet.getPermissions()).toEqual(permissions)
    expect(walletSession?.namespaces).toBe(namespaces)
    expect(dapp.getAccounts()[0]).toBe(await getAddressFromPublicKey(oldPublicKey))
  })

  it('ends on the last account when two changes overlap', async () => {
    const lastAddress = await getAddressFromPublicKey(thirdPublicKey)
    whilePublishing = slowRelay

    await Promise.all([changeAccountTo(newPublicKey), changeAccountTo(thirdPublicKey)])

    expect(walletWire.update).toHaveBeenCalledTimes(2)
    expect(await wallet.getPermissions()).toEqual([
      expect.objectContaining({ address: lastAddress })
    ])
    expect(dapp.getAccounts()[0]).toBe(lastAddress)
  })

  it('keeps one permission when changes overlap and storage is slower than the relay', async () => {
    storage.slow = true

    await Promise.all([
      changeAccountTo(newPublicKey),
      changeAccountTo(thirdPublicKey),
      changeAccountTo(newPublicKey)
    ])

    const lastAddress = await getAddressFromPublicKey(newPublicKey)
    expect(await wallet.getPermissions()).toEqual([
      expect.objectContaining({ address: lastAddress })
    ])
    expect(dapp.getAccounts()[0]).toBe(lastAddress)
  })

  it('sends the next change after one that the relay did not take', async () => {
    relay = 'refuses'
    whilePublishing = async () => {
      await slowRelay()
      if (walletWire.update.mock.calls.length === 2) {
        relay = 'delivers'
      }
    }

    const [first, second] = await Promise.allSettled([
      changeAccountTo(newPublicKey),
      changeAccountTo(thirdPublicKey)
    ])

    expect([first.status, second.status]).toEqual(['rejected', 'fulfilled'])
    const lastAddress = await getAddressFromPublicKey(thirdPublicKey)
    expect(await wallet.getPermissions()).toEqual([
      expect.objectContaining({ address: lastAddress })
    ])
    expect(dapp.getAccounts()[0]).toBe(lastAddress)
  })

  it('stores no account when the session ends during a change, nor for the change that waits', async () => {
    whilePublishing = async () => {
      await slowRelay()
      walletSession = undefined
      for (const handler of handlers.get('session_delete') ?? []) {
        await handler({ id: 2, topic: 'current' })
      }
    }

    const results = await Promise.allSettled([
      changeAccountTo(newPublicKey),
      changeAccountTo(thirdPublicKey)
    ])

    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
    expect(walletWire.update).toHaveBeenCalledTimes(1)
    const stored = (await wallet.getPermissions()).map((permission) => permission.address)
    expect(stored).not.toContain(await getAddressFromPublicKey(newPublicKey))
    expect(stored).not.toContain(await getAddressFromPublicKey(thirdPublicKey))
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
