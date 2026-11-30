import {
  BeaconErrorType,
  BeaconMessageType,
  ConnectionContext,
  ExtendedP2PPairingRequest,
  Origin,
  SigningType
} from '@ecadlabs/beacon-types'
import { LocalStorage, Transport } from '@ecadlabs/beacon-core'
import { WalletClient } from '../../src/client/WalletClient'
import { WalletP2PTransport } from '../../src/transports/WalletP2PTransport'

type HandleResponse = (
  message: Record<string, unknown>,
  connectionContext: ConnectionContext
) => Promise<void>

describe('WalletClient sign_payload_request consistency validation', () => {
  const peerA: ExtendedP2PPairingRequest = {
    id: 'peer-a',
    type: 'p2p-pairing-request',
    name: 'dApp A',
    version: '2',
    publicKey: 'pubkey-a',
    relayServer: 'matrix.example.org',
    senderId: 'sender-a'
  }

  let client: WalletClient | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (client) {
      await client.destroy().catch(() => undefined)
      client = undefined
    }
  })

  async function setupWalletClient() {
    vi.spyOn(WalletP2PTransport.prototype, 'connect').mockImplementation(async function (
      this: WalletP2PTransport
    ) {
      await Transport.prototype.connect.call(this)
    })
    vi.spyOn(WalletP2PTransport.prototype, 'disconnect').mockImplementation(async function (
      this: WalletP2PTransport
    ) {
      await Transport.prototype.disconnect.call(this)
    })
    vi.spyOn(WalletP2PTransport.prototype, 'addListener').mockResolvedValue(undefined)

    const wallet = new WalletClient({
      name: 'Test Wallet',
      storage: new LocalStorage(`wallet-sign-payload-${Math.random()}`)
    })
    client = wallet

    vi.spyOn(wallet, 'getPeers').mockResolvedValue([peerA])
    vi.spyOn(wallet, 'getAppMetadata').mockResolvedValue({
      senderId: peerA.senderId,
      name: peerA.name
    })
    await (
      wallet as unknown as {
        appMetadataManager: {
          addAppMetadata: (meta: { senderId: string; name: string }) => Promise<void>
        }
      }
    ).appMetadataManager.addAppMetadata({
      senderId: peerA.senderId,
      name: peerA.name
    })
    const respondErrorSpy = vi.spyOn(wallet, 'respondError').mockResolvedValue(undefined)
    const sendAckSpy = vi
      .spyOn(
        wallet as unknown as { sendAcknowledgeResponse: (...args: unknown[]) => Promise<void> },
        'sendAcknowledgeResponse'
      )
      .mockResolvedValue(undefined)

    const delivered: unknown[] = []
    await wallet.init()
    await wallet.connect((message) => {
      delivered.push(message)
    })

    const handleResponse = (wallet as unknown as { handleResponse: HandleResponse }).handleResponse
    const connectionContext: ConnectionContext = {
      origin: Origin.P2P,
      id: peerA.publicKey
    }

    return { wallet, delivered, respondErrorSpy, sendAckSpy, handleResponse, connectionContext }
  }

  it('rejects flat v2 sign_payload_request with RAW + 03 prefix and never delivers to wallet', async () => {
    const { delivered, respondErrorSpy, sendAckSpy, handleResponse, connectionContext } =
      await setupWalletClient()

    await handleResponse(
      {
        id: 'req-v2-raw-03',
        version: '2',
        senderId: peerA.senderId,
        type: BeaconMessageType.SignPayloadRequest,
        signingType: SigningType.RAW,
        payload: '03abcdef',
        sourceAddress: 'tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb'
      },
      connectionContext
    )

    expect(sendAckSpy).toHaveBeenCalledTimes(1)
    expect(respondErrorSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'req-v2-raw-03' }),
      BeaconErrorType.PARAMETERS_INVALID_ERROR
    )
    expect(delivered).toHaveLength(0)
  })

  it('rejects flat v2 sign_payload_request with missing or unknown signingType using SIGNATURE_TYPE_NOT_SUPPORTED', async () => {
    const { delivered, respondErrorSpy, handleResponse, connectionContext } =
      await setupWalletClient()

    await handleResponse(
      {
        id: 'req-v2-missing-type',
        version: '2',
        senderId: peerA.senderId,
        type: BeaconMessageType.SignPayloadRequest,
        payload: 'hello',
        sourceAddress: 'tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb'
      },
      connectionContext
    )

    expect(respondErrorSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'req-v2-missing-type' }),
      BeaconErrorType.SIGNATURE_TYPE_NOT_SUPPORTED
    )
    expect(delivered).toHaveLength(0)
  })

  it('rejects v3 wrapped sign_payload_request with RAW + 03 prefix', async () => {
    const { delivered, respondErrorSpy, sendAckSpy, handleResponse, connectionContext } =
      await setupWalletClient()

    await handleResponse(
      {
        id: 'req-v3-raw-03',
        version: '3',
        senderId: peerA.senderId,
        message: {
          blockchainIdentifier: 'tezos',
          type: BeaconMessageType.BlockchainRequest,
          accountId: 'acc-1',
          blockchainData: {
            type: BeaconMessageType.SignPayloadRequest,
            signingType: SigningType.RAW,
            payload: '03abcd '
          }
        }
      },
      connectionContext
    )

    expect(sendAckSpy).toHaveBeenCalledTimes(1)
    expect(respondErrorSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'req-v3-raw-03' }),
      BeaconErrorType.PARAMETERS_INVALID_ERROR
    )
    expect(delivered).toHaveLength(0)
  })

  it.each([['sign_payload_request'], 123, {}, null])(
    'rejects v3 wrapped request with non-string blockchainData.type %j',
    async (badType) => {
      const { delivered, respondErrorSpy, handleResponse, connectionContext } =
        await setupWalletClient()

      await handleResponse(
        {
          id: `req-v3-bad-type-${String(badType)}`,
          version: '3',
          senderId: peerA.senderId,
          message: {
            blockchainIdentifier: 'tezos',
            type: BeaconMessageType.BlockchainRequest,
            accountId: 'acc-1',
            blockchainData: {
              type: badType,
              signingType: SigningType.RAW,
              payload: '03abcdef'
            }
          }
        },
        connectionContext
      )

      expect(respondErrorSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: `req-v3-bad-type-${String(badType)}` }),
        BeaconErrorType.PARAMETERS_INVALID_ERROR
      )
      expect(delivered).toHaveLength(0)
    }
  )

  it('delivers valid v2 and v3 sign_payload_request messages normally', async () => {
    const { delivered, respondErrorSpy, handleResponse, connectionContext } =
      await setupWalletClient()

    await handleResponse(
      {
        id: 'req-v2-valid',
        version: '2',
        senderId: peerA.senderId,
        type: BeaconMessageType.SignPayloadRequest,
        signingType: SigningType.OPERATION,
        payload: '03abcdef',
        sourceAddress: 'tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb'
      },
      connectionContext
    )

    await handleResponse(
      {
        id: 'req-v3-valid',
        version: '3',
        senderId: peerA.senderId,
        message: {
          blockchainIdentifier: 'tezos',
          type: BeaconMessageType.BlockchainRequest,
          accountId: 'acc-1',
          blockchainData: {
            type: BeaconMessageType.SignPayloadRequest,
            signingType: SigningType.MICHELINE,
            payload: '05010000000474657374'
          }
        }
      },
      connectionContext
    )

    expect(respondErrorSpy).not.toHaveBeenCalled()
    expect(delivered).toHaveLength(2)
  })
})
