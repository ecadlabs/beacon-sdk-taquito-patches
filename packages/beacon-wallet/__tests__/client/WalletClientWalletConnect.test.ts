import { LocalStorage, getSenderId } from '@ecadlabs/beacon-core'
import {
  NetworkType,
  PermissionScope,
  BeaconErrorType,
  BeaconMessageType,
  OperationRequestOutput,
  PermissionRequestOutput,
  SignPayloadRequestOutput,
  TezosOperationType,
  TezosRpcError,
  TransportStatus,
  TransportType
} from '@ecadlabs/beacon-types'
import { serializeBeaconErrorToJsonRpcError } from '@ecadlabs/beacon-transport-walletconnect'
import { getAddressFromPublicKey } from '@ecadlabs/beacon-utils'
import { WalletClient } from '../../src/client/WalletClient'
import { WalletConnectProposalRejectedError } from '../../src/index'
import type { WalletRequestOutputMessage } from '../../src/types/WalletRequestOutputMessage'

type EventHandler = (event: unknown) => void | Promise<void>
const DAPP_WC_PK = '1111111111111111111111111111111111111111111111111111111111111111'

const createMockSignClient = () => {
  const handlers = new Map<string, Set<EventHandler>>()
  const sessions = new Map<string, Record<string, unknown>>()

  return {
    on: vi.fn((event: string, handler: EventHandler) => {
      if (!handlers.has(event)) {
        handlers.set(event, new Set())
      }
      handlers.get(event)?.add(handler)
    }),
    off: vi.fn((event: string, handler: EventHandler) => {
      handlers.get(event)?.delete(handler)
    }),
    pair: vi.fn().mockResolvedValue(undefined),
    approve: vi.fn().mockImplementation(async ({ id, namespaces, sessionProperties }) => {
      const topic = `topic-${id}`
      const session = {
        topic,
        namespaces,
        sessionProperties,
        peer: {
          publicKey: DAPP_WC_PK,
          metadata: {
            name: 'WC dApp',
            url: 'https://wc-dapp.example',
            icons: ['https://wc-dapp.example/icon.png']
          }
        }
      }
      sessions.set(topic, session)

      return { topic, acknowledged: vi.fn().mockResolvedValue(session) }
    }),
    reject: vi.fn().mockResolvedValue(undefined),
    respond: vi.fn().mockResolvedValue(undefined),
    emit: vi.fn().mockResolvedValue(undefined),
    // Like sign-client: the session has the new namespaces when update() returns.
    update: vi.fn(async ({ topic, namespaces }: { topic: string; namespaces: unknown }) => {
      sessions.set(topic, { ...sessions.get(topic), namespaces })

      return { acknowledged: vi.fn().mockResolvedValue(undefined) }
    }),
    disconnect: vi.fn().mockResolvedValue(undefined),
    core: {
      relayer: {
        transportOpen: vi.fn().mockResolvedValue(undefined),
        transportClose: vi.fn().mockResolvedValue(undefined)
      },
      crypto: { keychain: { has: vi.fn(() => true) } }
    },
    session: {
      getAll: vi.fn(() => [...sessions.values()]),
      get: vi.fn((topic: string) => sessions.get(topic))
    },
    trigger: async (event: string, payload: unknown) => {
      for (const handler of [...(handlers.get(event) ?? [])]) {
        await handler(payload)
      }
    }
  }
}

let currentSignClient = createMockSignClient()

vi.mock('@walletconnect/sign-client', () => ({
  default: {
    init: vi.fn(async () => currentSignClient)
  }
}))

vi.mock('@ecadlabs/beacon-transport-walletconnect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ecadlabs/beacon-transport-walletconnect')>()),
  initWalletConnectSignClient: vi.fn(async () => currentSignClient)
}))

describe('WalletClient with walletConnectOptions', () => {
  const pkh = 'tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb'
  const pk = 'edpkuSLWfVU1Vq7Jg9FucPyKmma6otcMHac9zG4oU1KMHSTBpJuGQ2'

  const proposeSession = async (id: number) => {
    await currentSignClient.trigger('session_proposal', {
      id,
      params: {
        id,
        proposer: {
          publicKey: DAPP_WC_PK,
          metadata: {
            name: 'WC dApp',
            url: 'https://wc-dapp.example',
            icons: ['https://wc-dapp.example/icon.png']
          }
        },
        requiredNamespaces: {
          tezos: {
            chains: ['tezos:mainnet'],
            methods: ['tezos_getAccounts', 'tezos_send', 'tezos_sign'],
            events: ['requestAcknowledged']
          }
        },
        sessionProperties: {
          beacon_sdk_version: '4.9.0-ecad-beta.0'
        }
      }
    })
  }

  beforeEach(() => {
    localStorage.clear()
    currentSignClient = createMockSignClient()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('initializes WalletWalletConnectTransport, delivers typed requests, preserves BeaconErrorType, and destroys cleanly', async () => {
    const walletClient = new WalletClient({
      name: 'My WC Wallet',
      storage: new LocalStorage(),
      walletConnectOptions: {
        projectId: 'test-project-id'
      }
    })

    const transportType = await walletClient.init()
    expect(transportType).toBe(TransportType.WALLETCONNECT)

    const delivered: WalletRequestOutputMessage[] = []
    await walletClient.connect((message) => {
      delivered.push(message)
    })

    await proposeSession(11)
    await vi.waitFor(() => expect(delivered).toHaveLength(1))
    const permRequest = delivered[0] as PermissionRequestOutput
    expect(permRequest.type).toBe(BeaconMessageType.PermissionRequest)

    await walletClient.respondPermission(permRequest, { publicKey: pk })
    expect(currentSignClient.approve).toHaveBeenCalledTimes(1)

    // 2. tezos_send -> OperationRequestOutput -> respondError(BROADCAST_ERROR)
    await currentSignClient.trigger('session_request', {
      id: 12,
      topic: 'topic-11',
      params: {
        chainId: 'tezos:mainnet',
        request: {
          method: 'tezos_send',
          params: {
            account: pkh,
            operations: [{ kind: TezosOperationType.TRANSACTION, amount: '500', destination: pkh }]
          }
        }
      }
    })

    await vi.waitFor(() => expect(delivered).toHaveLength(2))
    const opRequest = delivered[1] as OperationRequestOutput
    expect(opRequest.type).toBe(BeaconMessageType.OperationRequest)

    await walletClient.respondError(opRequest, BeaconErrorType.BROADCAST_ERROR)
    expect(currentSignClient.respond).toHaveBeenCalledWith({
      topic: 'topic-11',
      response: {
        id: 12,
        jsonrpc: '2.0',
        error: serializeBeaconErrorToJsonRpcError(BeaconErrorType.BROADCAST_ERROR)
      }
    })

    // 3. tezos_sign -> SignPayloadRequestOutput -> respondError(TRANSACTION_INVALID_ERROR, rpcErrors)
    await currentSignClient.trigger('session_request', {
      id: 13,
      topic: 'topic-11',
      params: {
        chainId: 'tezos:mainnet',
        request: {
          method: 'tezos_sign',
          params: {
            account: pkh,
            payload: '05010000000474657374'
          }
        }
      }
    })

    await vi.waitFor(() => expect(delivered).toHaveLength(3))
    const signRequest = delivered[2] as SignPayloadRequestOutput
    expect(signRequest.type).toBe(BeaconMessageType.SignPayloadRequest)

    const rpcErrors: TezosRpcError[] = [
      { kind: 'permanent', id: 'proto.021-PsQuebec.michelson_v1.script_rejected' }
    ]
    await walletClient.respondError(
      signRequest,
      BeaconErrorType.TRANSACTION_INVALID_ERROR,
      rpcErrors
    )
    expect(currentSignClient.respond).toHaveBeenLastCalledWith({
      topic: 'topic-11',
      response: {
        id: 13,
        jsonrpc: '2.0',
        error: serializeBeaconErrorToJsonRpcError(
          BeaconErrorType.TRANSACTION_INVALID_ERROR,
          rpcErrors
        )
      }
    })

    await expect(walletClient.destroy()).resolves.toBeUndefined()
  })
  it.each([
    ['duplicate required network', ['mainnet', 'mainnet'], [], 'mainnet', 'approve'],
    ['multiple required networks', ['mainnet', 'shadownet'], [], 'mainnet', 'reject-proposal'],
    [
      'required network with optional alternatives',
      ['mainnet'],
      ['mainnet', 'shadownet'],
      'mainnet',
      'approve'
    ],
    ['optional-only network selection', [], ['mainnet', 'shadownet'], 'shadownet', 'approve'],
    [
      'optional network in place of the required one',
      ['mainnet'],
      ['mainnet', 'shadownet'],
      'shadownet',
      'reject-response'
    ],
    ['network outside the proposal', [], ['mainnet', 'shadownet'], 'custom', 'reject-response']
  ] as const)(
    'approves only the consented network: %s',
    async (_label, requiredNetworks, optionalNetworks, selectedNetwork, outcome) => {
      const walletClient = new WalletClient({
        name: 'Network consent wallet',
        storage: new LocalStorage(),
        walletConnectOptions: { projectId: 'test-project-id' }
      })
      await walletClient.init()
      const delivered: WalletRequestOutputMessage[] = []
      await walletClient.connect((message) => {
        delivered.push(message)
      })
      const namespace = (networks: readonly string[]) => ({
        chains: networks.map((network) => `tezos:${network}`),
        methods: ['tezos_getAccounts', 'tezos_sign'],
        events: []
      })
      await currentSignClient.trigger('session_proposal', {
        id: 31,
        params: {
          id: 31,
          proposer: { publicKey: DAPP_WC_PK, metadata: { name: 'WC dApp', url: '', icons: [] } },
          requiredNamespaces: requiredNetworks.length ? { tezos: namespace(requiredNetworks) } : {},
          optionalNamespaces: optionalNetworks.length ? { tezos: namespace(optionalNetworks) } : {},
          sessionProperties: { beacon_sdk_version: '4.9.0-ecad' }
        }
      })

      if (outcome === 'reject-proposal') {
        expect(delivered).toHaveLength(0)
        expect(currentSignClient.reject).toHaveBeenCalledWith({
          id: 31,
          reason: { code: 5100, message: 'Unsupported chains.' }
        })
      } else {
        await vi.waitFor(() => expect(delivered).toHaveLength(1))
        const response = walletClient.respondPermission(delivered[0] as PermissionRequestOutput, {
          publicKey: pk,
          network: { type: selectedNetwork as NetworkType }
        })
        if (outcome === 'reject-response') {
          await expect(response).rejects.toThrow('network was not requested')
          expect(currentSignClient.reject).toHaveBeenCalledWith({
            id: 31,
            reason: serializeBeaconErrorToJsonRpcError(BeaconErrorType.NETWORK_NOT_SUPPORTED)
          })
        } else {
          await response
          expect(currentSignClient.approve.mock.calls[0][0].namespaces.tezos.accounts).toEqual([
            `tezos:${selectedNetwork}:${await getAddressFromPublicKey(pk)}`,
            `tezos:${selectedNetwork}:${pk}`
          ])
          expect(
            (await walletClient.getPermissions()).map((permission) => permission.network.type)
          ).toEqual([selectedNetwork])
        }
      }
      if (outcome !== 'approve') {
        expect(currentSignClient.approve).not.toHaveBeenCalled()
        expect(await walletClient.getPermissions()).toEqual([])
      }

      await walletClient.destroy()
    }
  )

  it('supports isLeader multi-tab coordination and closeRelayer / openRelayer on WalletClient', async () => {
    let isLeader = false
    const walletClient = new WalletClient({
      name: 'MultiTab WC Wallet',
      storage: new LocalStorage('wc-multitab-wallet'),
      walletConnectOptions: {
        projectId: 'test-project-id'
      },
      isLeader: () => isLeader
    })

    await walletClient.init()
    await walletClient.connect(() => {})

    // Follower tab does not initialize SignClient and reports SECONDARY_TAB_CONNECTED on WC transport
    expect(currentSignClient.on).not.toHaveBeenCalled()

    // Promote tab to leader and open relayer
    isLeader = true
    await walletClient.openRelayer()
    expect(currentSignClient.core.relayer.transportOpen).toHaveBeenCalledTimes(1)
    expect(currentSignClient.on).toHaveBeenCalledTimes(4)
    expect(await walletClient.getConnectionInfo()).toMatchObject({
      status: TransportStatus.CONNECTED
    })

    // Close relayer on logout
    await walletClient.closeRelayer()
    expect(currentSignClient.core.relayer.transportClose).toHaveBeenCalledTimes(1)

    // Reopen relayer on login
    await walletClient.openRelayer('wss://relay.walletconnect.com')
    expect(currentSignClient.core.relayer.transportOpen).toHaveBeenLastCalledWith(
      'wss://relay.walletconnect.com'
    )

    await walletClient.destroy()
  })

  it.each([false, true])(
    'cleans up a rejected proposal (existing permission: %s)',
    async (existing) => {
      const walletClient = new WalletClient({
        name: 'My WC Wallet',
        storage: new LocalStorage(),
        walletConnectOptions: { projectId: 'test-project-id' }
      })
      const delivered: WalletRequestOutputMessage[] = []
      try {
        await walletClient.init()
        await walletClient.connect((message) => {
          delivered.push(message)
        })
        if (existing) {
          await proposeSession(10)
          await vi.waitFor(() => expect(delivered).toHaveLength(1))
          await walletClient.respondPermission(delivered[0] as PermissionRequestOutput, {
            publicKey: pk
          })
          currentSignClient.approve.mockClear()
        }
        const before = await walletClient.getPermissions()
        expect(before).toHaveLength(existing ? 1 : 0)
        await proposeSession(11)
        await vi.waitFor(() => expect(delivered).toHaveLength(existing ? 2 : 1))
        const request = delivered[delivered.length - 1] as PermissionRequestOutput
        const partial = { publicKey: pk, scopes: [PermissionScope.OPERATION_REQUEST] }

        currentSignClient.reject.mockRejectedValueOnce(new Error('temporary relay failure'))
        await expect(walletClient.respondPermission(request, partial)).rejects.toThrow(
          'temporary relay failure'
        )
        expect(walletClient.getPendingRequests()).toHaveLength(1)
        expect(await walletClient.getPermissions()).toEqual(before)

        const rejection = walletClient.respondPermission(request, partial)
        await expect(rejection).rejects.toThrow(/tezos_sign/)
        await expect(rejection).rejects.toBeInstanceOf(WalletConnectProposalRejectedError)
        expect(currentSignClient.reject).toHaveBeenCalledTimes(2)
        expect(await walletClient.getPermissions()).toEqual(before)
        expect(walletClient.getPendingRequests()).toHaveLength(0)
        await expect(walletClient.respondPermission(request, { publicKey: pk })).rejects.toThrow(
          /No matching request/
        )
        expect(currentSignClient.approve).not.toHaveBeenCalled()
      } finally {
        await walletClient.destroy()
      }
    }
  )

  it('keeps the previous permission when the WalletConnect session update fails', async () => {
    const walletClient = new WalletClient({
      name: 'Account change wallet',
      storage: new LocalStorage(),
      walletConnectOptions: { projectId: 'test-project-id' }
    })
    try {
      await walletClient.init()
      const delivered: WalletRequestOutputMessage[] = []
      await walletClient.connect((message) => {
        delivered.push(message)
      })
      await proposeSession(41)
      await vi.waitFor(() => expect(delivered).toHaveLength(1))
      await walletClient.respondPermission(delivered[0] as PermissionRequestOutput, {
        publicKey: pk
      })
      const failure = new Error('relay unavailable')
      currentSignClient.update.mockRejectedValueOnce(failure)

      await expect(
        walletClient.changeAccount(await getSenderId(DAPP_WC_PK), {
          publicKey: 'edpktpzo8UZieYaJZgCHP6M6hKHPdWBSNqxvmEt6dwWRgxDh1EAFw9',
          network: { type: NetworkType.MAINNET },
          scopes: [PermissionScope.SIGN, PermissionScope.OPERATION_REQUEST]
        })
      ).rejects.toBe(failure)

      expect((await walletClient.getPermissions()).map((permission) => permission.address)).toEqual(
        [await getAddressFromPublicKey(pk)]
      )
    } finally {
      await walletClient.destroy()
    }
  })
})
