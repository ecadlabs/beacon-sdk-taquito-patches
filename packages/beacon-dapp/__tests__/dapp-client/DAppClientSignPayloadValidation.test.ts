import {
  AccountInfo,
  NetworkType,
  Origin,
  ParametersInvalidBeaconError,
  SigningType
} from '@ecadlabs/beacon-types'
import { LocalStorage } from '@ecadlabs/beacon-core'
import { DAppClient } from '../../src/dapp-client/DAppClient'

describe('DAppClient.requestSignPayload consistency validation', () => {
  const activeAccount: AccountInfo = {
    accountIdentifier: 'acc-1',
    senderId: 'sender-1',
    origin: { type: Origin.P2P, id: 'peer-1' },
    address: 'tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb',
    publicKey: 'edpkvGfVyVHcB6v1P3P1mB6P5v6yV6v1P3P1mB6P5v6yV6v1P3P1mB',
    network: { type: NetworkType.MAINNET },
    scopes: [],
    connectedAt: Date.now(),
    walletType: 'implicit'
  }

  let client: DAppClient | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (client) {
      await client.destroy().catch(() => undefined)
      client = undefined
    }
  })

  function createClient() {
    const dapp = new DAppClient({
      name: 'SignPayload Validation Test',
      storage: new LocalStorage(`dapp-sign-payload-${Math.random()}`)
    })
    client = dapp
    vi.spyOn(dapp, 'getActiveAccount').mockResolvedValue(activeAccount)
    vi.spyOn(
      dapp as unknown as { checkMakeRequest: () => Promise<boolean> },
      'checkMakeRequest'
    ).mockResolvedValue(true)
    const makeRequestSpy = vi
      .spyOn(
        dapp as unknown as { makeRequest: (...args: unknown[]) => Promise<unknown> },
        'makeRequest'
      )
      .mockResolvedValue({
        message: {
          id: 'resp-1',
          version: '2',
          senderId: 'sender-1',
          type: 'sign_payload_response',
          signingType: SigningType.RAW,
          signature: 'edsig...'
        },
        connectionInfo: { origin: Origin.P2P, id: 'peer-1' }
      })
    return { dapp, makeRequestSpy }
  }

  it.each(['', '03abcd', '0x03abcd', '03abcd ', '03abcd\n', '03abc', '03abcdzz'])(
    'rejects RAW payload %j with ParametersInvalidBeaconError',
    async (payload) => {
      const { dapp, makeRequestSpy } = createClient()
      await expect(
        dapp.requestSignPayload({ signingType: SigningType.RAW, payload })
      ).rejects.toBeInstanceOf(ParametersInvalidBeaconError)
      expect(makeRequestSpy).not.toHaveBeenCalled()
    }
  )

  it('rejects unknown signingType instead of falling back to RAW', async () => {
    const { dapp, makeRequestSpy } = createClient()
    await expect(
      dapp.requestSignPayload({
        signingType: 'bogus' as unknown as SigningType,
        payload: 'hello'
      })
    ).rejects.toBeInstanceOf(ParametersInvalidBeaconError)
    expect(makeRequestSpy).not.toHaveBeenCalled()
  })

  it('rejects non-hex or odd-length operation and micheline payloads', async () => {
    const { dapp, makeRequestSpy } = createClient()
    await expect(
      dapp.requestSignPayload({ signingType: SigningType.OPERATION, payload: '03abc' })
    ).rejects.toBeInstanceOf(ParametersInvalidBeaconError)
    await expect(
      dapp.requestSignPayload({ signingType: SigningType.MICHELINE, payload: '05zzzz' })
    ).rejects.toBeInstanceOf(ParametersInvalidBeaconError)
    expect(makeRequestSpy).not.toHaveBeenCalled()
  })

  it('strips 0x prefix on valid operation/micheline payloads and defaults omitted signingType to RAW', async () => {
    const { dapp, makeRequestSpy } = createClient()

    await dapp.requestSignPayload({ signingType: SigningType.OPERATION, payload: '0x03abcdef' })
    expect(makeRequestSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ signingType: SigningType.OPERATION, payload: '03abcdef' })
    )

    await dapp.requestSignPayload({ payload: 'Hello Tezos' })
    expect(makeRequestSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ signingType: SigningType.RAW, payload: 'Hello Tezos' })
    )
  })
})
