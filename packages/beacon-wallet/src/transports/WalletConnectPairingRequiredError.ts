/**
 * Thrown by `WalletClient.changeAccount` and `WalletWalletConnectTransport.updateSessionAccounts`
 * when the dApp's WalletConnect session cannot take the new accounts: they leave out a network or
 * method that the dApp required when it paired. WalletConnect rejects such a session update, so
 * none is sent, and the session and the stored permission stay as they were. The dApp has to pair
 * again to use the new network or a smaller set of methods.
 */
export class WalletConnectPairingRequiredError extends Error {
  public override readonly name = 'WalletConnectPairingRequiredError'

  constructor(
    public readonly topic: string,
    /** Why WalletConnect would reject the update. */
    public readonly reason: string
  ) {
    super(
      `The dApp has to pair again for this account change. Its WalletConnect session cannot be updated: ${reason.replace(/\s+/g, ' ')}`
    )
  }
}
