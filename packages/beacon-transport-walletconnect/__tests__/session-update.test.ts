import type { SessionTypes } from '@walletconnect/types'
import { getNonConformingUpdateReason } from '../src/session-update'

describe('getNonConformingUpdateReason', () => {
  const methods = ['tezos_getAccounts', 'tezos_send', 'tezos_sign']
  const address = 'tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb'
  const now = Math.floor(Date.now() / 1000)
  const client = ({ expiry = now + 60, sessions = ['topic'], keys = ['topic'] } = {}) => ({
    session: {
      getAll: () =>
        sessions.map(
          (topic) =>
            ({
              topic,
              expiry,
              requiredNamespaces: { tezos: { chains: ['tezos:mainnet'], methods, events: [] } },
              namespaces: {}
            }) as unknown as SessionTypes.Struct
        )
    },
    core: { crypto: { keychain: { has: (tag: string) => keys.includes(tag) } } }
  })
  const namespaces = (network: string, granted = methods): SessionTypes.Namespaces => ({
    tezos: { accounts: [`tezos:${network}:${address}`], methods: granted, events: [] }
  })

  it('accepts namespaces that keep the required chain and methods', () => {
    expect(getNonConformingUpdateReason(client(), 'topic', namespaces('mainnet'))).toBeUndefined()
  })

  it.each([
    ['another chain', namespaces('ghostnet'), /chains don't satisfy/],
    ['fewer methods', namespaces('mainnet', methods.slice(0, 2)), /methods don't satisfy/]
  ])('returns the WalletConnect reason for %s', (_case, update, reason) => {
    expect(getNonConformingUpdateReason(client(), 'topic', update)).toMatch(reason)
  })

  it.each([
    ['missing', client({ sessions: [] })],
    ['expired', client({ expiry: now - 1 })],
    ['without a keychain key', client({ keys: [] })]
  ])('leaves a %s session to update()', (_state, sessionClient) => {
    expect(
      getNonConformingUpdateReason(sessionClient, 'topic', namespaces('ghostnet'))
    ).toBeUndefined()
  })
})
