import type { SessionTypes } from '@walletconnect/types'
import { isConformingNamespaces, isExpired } from '@walletconnect/utils'

/** The parts of a SignClient that `update()` checks before it checks the namespaces. */
export interface SessionUpdateClient {
  session: { getAll(): SessionTypes.Struct[] }
  core: { crypto: { keychain: { has(tag: string): boolean } } }
}

/**
 * Why sign-client's `update()` would refuse `namespaces` for the session on `topic` because they
 * leave out a chain, method or event the session requires, or `undefined` when they conform.
 * Also `undefined` when the session is missing, expired or has no key in the keychain:
 * `update()` reports those itself, and it deletes an expired or keyless session.
 */
export const getNonConformingUpdateReason = (
  client: SessionUpdateClient,
  topic: string,
  namespaces: SessionTypes.Namespaces
): string | undefined => {
  const session = client.session.getAll().find((entry) => entry.topic === topic)
  if (!session || isExpired(session.expiry) || !client.core.crypto.keychain.has(topic)) {
    return undefined
  }

  return isConformingNamespaces(session.requiredNamespaces ?? {}, namespaces, 'update()')?.message
}
