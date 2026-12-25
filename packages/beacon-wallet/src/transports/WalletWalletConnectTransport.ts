import { Logger, PeerManager, Serializer, Transport, getSenderId } from '@ecadlabs/beacon-core'
import {
  BEACON_REQUEST_ACK_ACCEPTED_PROPERTY,
  BEACON_REQUEST_ACK_VERSION,
  getNonConformingUpdateReason,
  initWalletConnectSignClient,
  offersCorrelatedAcknowledgements,
  parseCorrelatedAcknowledgement,
  serializeBeaconErrorToJsonRpcError,
  supportsCorrelatedAcknowledgements,
  type CorrelatedRequestAcknowledgement
} from '@ecadlabs/beacon-transport-walletconnect'
import {
  AcknowledgeResponse,
  BeaconErrorType,
  BeaconMessageType,
  ChangeAccountRequest,
  ConnectionContext,
  DisconnectMessage,
  ErrorResponse,
  ExtendedWalletConnectPairingRequest,
  NetworkType,
  OperationRequest,
  OperationResponse,
  Origin,
  PermissionRequest,
  PermissionResponse,
  PermissionScope,
  SignPayloadRequest,
  SignPayloadResponse,
  SigningType,
  Storage,
  StorageKey,
  TezosOperation,
  TransportStatus,
  TransportType
} from '@ecadlabs/beacon-types'
import {
  KeyPair,
  generateGUID,
  getAddressFromPublicKey,
  isPublicKeySC
} from '@ecadlabs/beacon-utils'
import type { ProposalTypes, SessionTypes, SignClientTypes } from '@walletconnect/types'
import { WalletConnectPairingRequiredError } from './WalletConnectPairingRequiredError'
import { WalletConnectProposalRejectedError } from './WalletConnectProposalRejectedError'
import { WalletConnectWalletCommunicationClient } from './WalletConnectWalletCommunicationClient'

const logger = new Logger('WalletWalletConnectTransport')
const TEZOS_NAMESPACE = 'tezos'
const DEFAULT_METHODS = ['tezos_getAccounts', 'tezos_send', 'tezos_sign']
const DEFAULT_EVENTS = ['chainChanged', 'accountsChanged', 'requestAcknowledged']
const WC_USER_DISCONNECTED = { code: 6000, message: 'User disconnected.' }
// WalletConnect SDK error codes. The wallet package does not depend on @walletconnect/utils.
const WC_UNAUTHORIZED_METHOD = 3001
const WC_USER_REJECTED_METHODS = 5002
const WC_UNSUPPORTED_METHODS = 5101
const JSON_RPC_METHOD_NOT_FOUND = -32601
const MAX_SEEN_SESSION_REQUESTS = 1000
// WalletConnect SDK reason for chains the wallet cannot approve.
const WC_UNSUPPORTED_CHAINS = { code: 5100, message: 'Unsupported chains.' }

type SignClientInstance = Awaited<ReturnType<typeof initWalletConnectSignClient>>

export interface WalletConnectAccountEntry {
  network: NetworkType
  address: string
  publicKey?: string
}

interface PendingProposal {
  kind: 'proposal'
  approval: { kind: 'pending' } | { kind: 'approved'; topic: string; completion: Promise<void> }
  proposalId: number
  proposerPublicKey: string
  senderId: string
  requiredTezos?: ProposalTypes.BaseRequiredNamespace
  optionalTezos?: ProposalTypes.BaseRequiredNamespace
  hasBeaconSdkVersion: boolean
  correlatedAcknowledgements: boolean
}

interface PendingSessionRequest {
  kind: 'request'
  wcRequestId: number
  topic: string
  chainId: string
  method: string
  // The dApp's request reference, echoed in the ACK of a negotiated session.
  acknowledgement?: CorrelatedRequestAcknowledgement
  senderId: string
}

type PendingWcEntry = PendingProposal | PendingSessionRequest

interface SessionPeerMetadata {
  topic: string
  peerPublicKey: string
  senderId: string
  hasBeaconSdkVersion: boolean
  correlatedAcknowledgements: boolean
  methods: string[]
  events: string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const proposalOffersAcknowledgements = (params: ProposalTypes.Struct): boolean =>
  offersCorrelatedAcknowledgements(params.sessionProperties, [
    ...(params.requiredNamespaces?.[TEZOS_NAMESPACE]?.events ?? []),
    ...(params.optionalNamespaces?.[TEZOS_NAMESPACE]?.events ?? [])
  ])

// A negotiated session echoes the dApp's request reference. The legacy ACK carries this
// wallet's own Beacon ID, which the dApp cannot correlate.
const acknowledgementData = (
  pending: PendingSessionRequest,
  ack: AcknowledgeResponse
): CorrelatedRequestAcknowledgement | { id: string } => pending.acknowledgement ?? { id: ack.id }

const requestAcknowledgement = (
  meta: SessionPeerMetadata,
  params: Record<string, unknown>
): CorrelatedRequestAcknowledgement | undefined =>
  meta.correlatedAcknowledgements ? parseCorrelatedAcknowledgement(params.beaconRequest) : undefined

const sessionAcceptsAcknowledgements = (session: SessionTypes.Struct | undefined): boolean =>
  supportsCorrelatedAcknowledgements(
    session?.sessionProperties,
    session?.namespaces?.[TEZOS_NAMESPACE]?.events ?? []
  )

const parseNetworkType = (chainId?: string): NetworkType => {
  if (!chainId) {
    return NetworkType.MAINNET
  }
  const parts = chainId.split(':')
  const rawNetwork = parts.length >= 2 ? parts[1] : parts[0]
  const matched = Object.values(NetworkType).find((value) => value === rawNetwork)

  return matched ?? NetworkType.CUSTOM
}

const inferSigningType = (payload: string): SigningType => {
  if (payload.startsWith('05')) {
    return SigningType.MICHELINE
  }
  if (payload.startsWith('03')) {
    return SigningType.OPERATION
  }

  return SigningType.RAW
}

const uniqueStrings = (items: readonly string[]): string[] => [...new Set(items)]

const extractScopesFromMethods = (methods: readonly string[]): PermissionScope[] => {
  const scopes: PermissionScope[] = []
  if (methods.includes('tezos_send')) {
    scopes.push(PermissionScope.OPERATION_REQUEST)
  }
  if (methods.includes('tezos_sign')) {
    scopes.push(PermissionScope.SIGN)
  }

  // tezos_getAccounts alone needs no signing scope.
  return scopes
}

const formatNamespaceAccounts = (
  accounts: readonly WalletConnectAccountEntry[],
  includePublicKey: boolean
): string[] => {
  const formatted: string[] = []
  for (const account of accounts) {
    const chainPrefix = `${TEZOS_NAMESPACE}:${account.network}`
    formatted.push(`${chainPrefix}:${account.address}`)
    if (includePublicKey && account.publicKey) {
      formatted.push(`${chainPrefix}:${account.publicKey}`)
    }
  }

  return uniqueStrings(formatted)
}

// The approval does not store beacon_sdk_version. A restored session whose namespace already
// lists a public key keeps that account format in later updates.
const includesPublicKeys = (session: SessionTypes.Struct | undefined): boolean =>
  Boolean(session?.sessionProperties?.beacon_sdk_version) ||
  (session?.namespaces?.[TEZOS_NAMESPACE]?.accounts ?? []).some((entry) =>
    isPublicKeySC(entry.split(':')[2] ?? '')
  )

const resolvePermissionAccount = async (
  permResponse: PermissionResponse
): Promise<{ publicKey?: string; address: string }> => {
  const publicKey = 'publicKey' in permResponse ? permResponse.publicKey : undefined
  if ('address' in permResponse && typeof permResponse.address === 'string') {
    return { publicKey, address: permResponse.address }
  }

  return {
    publicKey,
    address: publicKey ? await getAddressFromPublicKey(publicKey) : ''
  }
}

const getGrantedMethods = (scopes: readonly PermissionScope[]): string[] => {
  const granted: string[] = ['tezos_getAccounts']
  if (scopes.includes(PermissionScope.OPERATION_REQUEST)) {
    granted.push('tezos_send')
  }
  if (scopes.includes(PermissionScope.SIGN)) {
    granted.push('tezos_sign')
  }

  return granted
}

const ungrantedMethods = (pending: PendingProposal, granted: ReadonlySet<string>): string[] =>
  (pending.requiredTezos?.methods ?? []).filter((method) => !granted.has(method))

type ProposalApprovalResult =
  | {
      kind: 'approve'
      accounts: string[]
      methods: string[]
      events: string[]
      sessionProperties?: Record<string, string>
    }
  | {
      kind: 'reject'
      reason: { code: number; message: string; data?: string }
    }

/**
 * One Beacon permission response grants one network. It must be the required chain when the
 * proposal has one, or one of the optional chains otherwise.
 */
const isConsentedNetwork = (pending: PendingProposal, network: NetworkType): boolean => {
  const required = uniqueStrings(pending.requiredTezos?.chains ?? [])
  const selected = `${TEZOS_NAMESPACE}:${network}`

  return required.length > 0
    ? required.length === 1 && required[0] === selected
    : (pending.optionalTezos?.chains ?? []).includes(selected)
}

const buildProposalApprovalPayload = async (
  pending: PendingProposal,
  permResponse: PermissionResponse
): Promise<ProposalApprovalResult> => {
  const grantedMethods = getGrantedMethods(permResponse.scopes)
  const grantedSet = new Set(grantedMethods)
  const requiredMethods = pending.requiredTezos?.methods ?? []
  const unsatisfiedRequired = ungrantedMethods(pending, grantedSet)
  if (unsatisfiedRequired.length > 0) {
    return {
      kind: 'reject',
      reason: {
        code: WC_USER_REJECTED_METHODS,
        message: `Required methods not granted: ${unsatisfiedRequired.join(', ')}`,
        data: serializeBeaconErrorToJsonRpcError(BeaconErrorType.NOT_GRANTED_ERROR).data
      }
    }
  }

  // Approve what the dApp asked for, limited to what the grant covers.
  const methods = uniqueStrings([
    ...requiredMethods,
    ...(pending.optionalTezos?.methods ?? [])
  ]).filter((method) => grantedSet.has(method))

  const { publicKey, address } = await resolvePermissionAccount(permResponse)
  if (!isConsentedNetwork(pending, permResponse.network.type)) {
    throw new Error('WalletConnect permission network was not requested by the proposal')
  }
  const events = uniqueStrings([
    ...(pending.requiredTezos?.events ?? []),
    ...(pending.optionalTezos?.events ?? []),
    ...DEFAULT_EVENTS
  ])

  // Other proposed chains were not shown to the user and receive no account.
  const accountEntries: WalletConnectAccountEntry[] = [
    { network: permResponse.network.type, address, publicKey }
  ]
  const accounts = formatNamespaceAccounts(accountEntries, pending.hasBeaconSdkVersion)
  const properties: Record<string, string> = {
    ...(publicKey && address ? { algo: 'ed25519', address, pubkey: publicKey } : {}),
    ...(pending.correlatedAcknowledgements
      ? { [BEACON_REQUEST_ACK_ACCEPTED_PROPERTY]: BEACON_REQUEST_ACK_VERSION }
      : {})
  }
  const sessionProperties = Object.keys(properties).length > 0 ? properties : undefined

  return { kind: 'approve', accounts, methods, events, sessionProperties }
}

const buildSessionBeaconMessage = (
  id: string,
  meta: SessionPeerMetadata,
  session: SessionTypes.Struct,
  chainId: string,
  request: { method: string; params: unknown }
): PermissionRequest | OperationRequest | SignPayloadRequest | undefined => {
  const requestParams = isRecord(request.params) ? request.params : {}
  const network = { type: parseNetworkType(chainId) }
  const sourceAddress = typeof requestParams.account === 'string' ? requestParams.account : ''
  const base = { id, version: '2', senderId: meta.senderId }
  if (request.method === 'tezos_getAccounts') {
    return {
      ...base,
      type: BeaconMessageType.PermissionRequest,
      appMetadata: {
        senderId: meta.senderId,
        name: session.peer.metadata.name,
        icon: session.peer.metadata.icons?.[0]
      },
      network,
      scopes: extractScopesFromMethods(meta.methods)
    }
  }
  if (request.method === 'tezos_send') {
    return {
      ...base,
      type: BeaconMessageType.OperationRequest,
      network,
      operationDetails: Array.isArray(requestParams.operations)
        ? (requestParams.operations as TezosOperation[])
        : [],
      sourceAddress
    }
  }
  if (request.method === 'tezos_sign') {
    const payload = typeof requestParams.payload === 'string' ? requestParams.payload : ''

    return {
      ...base,
      type: BeaconMessageType.SignPayloadRequest,
      signingType: inferSigningType(payload),
      payload,
      sourceAddress
    }
  }

  return undefined
}

export class WalletWalletConnectTransport extends Transport<
  ExtendedWalletConnectPairingRequest,
  StorageKey.TRANSPORT_WALLETCONNECT_PEERS_WALLET,
  WalletConnectWalletCommunicationClient
> {
  public override readonly type: TransportType = TransportType.WALLETCONNECT

  private signClient?: SignClientInstance
  private initPromise?: Promise<SignClientInstance>
  private generation = 0
  private relayerClosed = false
  private readonly closedTopics = new Set<string>()
  private readonly responsesInFlight = new WeakMap<PendingWcEntry, Promise<void>>()
  private listenersAttached = false
  private readonly serializer = new Serializer()
  private readonly pendingByBeaconId = new Map<string, PendingWcEntry>()
  private readonly seenSessionRequests = new Set<string>()
  private readonly sessionMetaByTopic = new Map<string, SessionPeerMetadata>()
  private readonly topicByPeerPublicKey = new Map<string, string>()
  private readonly sessionUpdates = new Map<string, Promise<void>>()

  private readonly onSessionProposalBound = (
    event: SignClientTypes.EventArguments['session_proposal']
  ): Promise<void> =>
    this.handleSessionProposal(event).catch((error: unknown) =>
      logger.error('session_proposal', error)
    )

  private readonly onSessionRequestBound = (
    event: SignClientTypes.EventArguments['session_request']
  ): Promise<void> =>
    this.handleSessionRequest(event).catch((error: unknown) =>
      logger.error('session_request', error)
    )

  private readonly onSessionDeleteBound = (
    event: SignClientTypes.EventArguments['session_delete']
  ): Promise<void> =>
    this.handleSessionClosed(event.topic).catch((error: unknown) =>
      logger.error('session_delete', error)
    )

  private readonly onSessionExpireBound = (
    event: SignClientTypes.EventArguments['session_expire']
  ): Promise<void> =>
    this.handleSessionClosed(event.topic).catch((error: unknown) =>
      logger.error('session_expire', error)
    )

  constructor(
    name: string,
    _keyPair: KeyPair,
    storage: Storage,
    private readonly wcOptions: SignClientTypes.Options,
    private readonly iconUrl?: string,
    private readonly appUrl?: string,
    private readonly isLeader?: () => boolean | Promise<boolean>
  ) {
    super(
      name,
      new WalletConnectWalletCommunicationClient(),
      new PeerManager<StorageKey.TRANSPORT_WALLETCONNECT_PEERS_WALLET>(
        storage,
        StorageKey.TRANSPORT_WALLETCONNECT_PEERS_WALLET
      )
    )
  }

  public static async isAvailable(): Promise<boolean> {
    return true
  }

  private checkIsLeader(): boolean | Promise<boolean> {
    return this.isLeader ? this.isLeader() : true
  }

  public async connect(): Promise<void> {
    if (this._isConnected === TransportStatus.CONNECTED) {
      return
    }
    const generation = this.generation
    this._isConnected = TransportStatus.CONNECTING
    try {
      const leaderResult = this.checkIsLeader()
      const leader = typeof leaderResult === 'boolean' ? leaderResult : await leaderResult
      if (generation !== this.generation) {
        return
      }
      if (!leader) {
        if (this.signClient && this.listenersAttached) {
          this.detachSignClientListeners(this.signClient)
        }
        this._isConnected = TransportStatus.SECONDARY_TAB_CONNECTED

        return
      }
      const signClient = await this.ensureSignClient()
      if (generation !== this.generation || this.signClient !== signClient) {
        return
      }
      if (this.relayerClosed) {
        await signClient.core?.relayer?.transportOpen()
        if (generation !== this.generation || this.signClient !== signClient) {
          return
        }
        this.relayerClosed = false
      }
      this.attachSignClientListeners(signClient)
      this._isConnected = TransportStatus.CONNECTED
    } catch (error) {
      if (generation === this.generation) {
        this._isConnected = TransportStatus.NOT_CONNECTED
      }
      throw error
    }
  }

  public async closeRelayer(): Promise<void> {
    const generation = this.generation
    const signClient = this.signClient
    if (!signClient) {
      if (this._isConnected !== TransportStatus.NOT_CONNECTED) {
        this._isConnected = TransportStatus.NOT_CONNECTED
      }

      return
    }
    await signClient.core.relayer.transportClose()
    if (generation !== this.generation || this.signClient !== signClient) {
      return
    }
    this.relayerClosed = true
    this._isConnected = TransportStatus.NOT_CONNECTED
  }

  public async openRelayer(relayUrl?: string): Promise<void> {
    const generation = this.generation
    const leaderResult = this.checkIsLeader()
    const leader = typeof leaderResult === 'boolean' ? leaderResult : await leaderResult
    if (generation !== this.generation) {
      return
    }
    if (!leader) {
      if (this.signClient && this.listenersAttached) {
        this.detachSignClientListeners(this.signClient)
      }
      this._isConnected = TransportStatus.SECONDARY_TAB_CONNECTED

      return
    }
    const signClient = await this.ensureSignClient()
    if (generation !== this.generation || this.signClient !== signClient) {
      return
    }
    if (relayUrl !== undefined) {
      await signClient.core.relayer.transportOpen(relayUrl)
    } else {
      await signClient.core.relayer.transportOpen()
    }
    if (generation !== this.generation || this.signClient !== signClient) {
      return
    }
    this.relayerClosed = false
    this.attachSignClientListeners(signClient)
    this._isConnected = TransportStatus.CONNECTED
  }

  public async disconnect(): Promise<void> {
    this.disconnectClient()
  }

  private disconnectClient(): void {
    this.generation++
    this.pendingByBeaconId.clear()
    if (this.signClient && this.listenersAttached) {
      this.detachSignClientListeners(this.signClient)
    }
    this._isConnected = TransportStatus.NOT_CONNECTED
  }

  public async doClientCleanup(): Promise<void> {
    this.disconnectClient()
    this.pendingByBeaconId.clear()
    this.seenSessionRequests.clear()
    this.sessionMetaByTopic.clear()
    this.topicByPeerPublicKey.clear()
    this.closedTopics.clear()
    this.sessionUpdates.clear()
    this.relayerClosed = false
    this.signClient = undefined
    this.initPromise = undefined
  }

  public override async addPeer(newPeer: ExtendedWalletConnectPairingRequest): Promise<void> {
    const generation = this.generation
    const admitted = await this.addPairingPeer(
      newPeer,
      () => generation === this.generation,
      () => true
    )
    if (!admitted || generation !== this.generation) {
      return
    }
    if (newPeer.uri) {
      const signClient = await this.ensureSignClient()
      if (generation === this.generation) {
        await signClient.pair({ uri: newPeer.uri })
      }
    }
  }

  public override async listen(): Promise<void> {
    const generation = this.generation
    const leaderResult = this.checkIsLeader()
    const leader = typeof leaderResult === 'boolean' ? leaderResult : await leaderResult
    if (!leader || generation !== this.generation) {
      return
    }
    const signClient = await this.ensureSignClient()
    if (generation === this.generation && this.signClient === signClient) {
      this.attachSignClientListeners(signClient)
    }
  }

  public override async send(
    serializedMessage: string,
    peer?: ExtendedWalletConnectPairingRequest
  ): Promise<void> {
    const generation = this.generation
    const deserialized = await this.serializer.deserialize(serializedMessage)
    if (
      generation !== this.generation ||
      !isRecord(deserialized) ||
      typeof deserialized.type !== 'string'
    ) {
      return
    }

    const signClient = await this.ensureSignClient()

    if (generation !== this.generation) {
      return
    }

    if (deserialized.type === BeaconMessageType.Disconnect) {
      await this.handleDisconnectPeer(signClient, peer)

      return
    }

    if (deserialized.type === BeaconMessageType.ChangeAccountRequest) {
      await this.handleChangeAccountRequest(
        signClient,
        deserialized as unknown as ChangeAccountRequest,
        peer
      )

      return
    }

    if (typeof deserialized.id !== 'string') {
      return
    }

    const pending = this.pendingByBeaconId.get(deserialized.id)
    if (!pending) {
      return
    }

    if (deserialized.type === BeaconMessageType.Acknowledge) {
      const ack = deserialized as unknown as AcknowledgeResponse
      if (pending.kind === 'request') {
        await signClient.emit({
          topic: pending.topic,
          event: { name: 'requestAcknowledged', data: acknowledgementData(pending, ack) },
          chainId: pending.chainId
        })
      }

      return
    }

    const existing = this.responsesInFlight.get(pending)
    if (existing) {
      return existing
    }
    const supported =
      deserialized.type === BeaconMessageType.Error ||
      deserialized.type === BeaconMessageType.PermissionResponse ||
      (pending.kind === 'request' &&
        (deserialized.type === BeaconMessageType.OperationResponse ||
          deserialized.type === BeaconMessageType.SignPayloadResponse))
    if (!supported) {
      return
    }
    const beaconId = deserialized.id
    const isCurrent = () =>
      generation === this.generation && this.pendingByBeaconId.get(beaconId) === pending
    const delivery =
      pending.kind === 'proposal'
        ? this.respondToProposal(signClient, pending, deserialized, isCurrent)
        : this.respondToSessionRequest(signClient, pending, deserialized, isCurrent)
    this.responsesInFlight.set(pending, delivery)
    try {
      await delivery
      if (isCurrent()) {
        this.pendingByBeaconId.delete(deserialized.id)
      }
    } finally {
      this.responsesInFlight.delete(pending)
    }
  }

  private async handleDisconnectPeer(
    signClient: SignClientInstance,
    peer?: ExtendedWalletConnectPairingRequest
  ): Promise<void> {
    if (!peer) {
      return
    }
    const topic = this.topicByPeerPublicKey.get(peer.publicKey)
    if (!topic) {
      return
    }
    this.clearTopic(topic)
    await signClient.disconnect({ topic, reason: WC_USER_DISCONNECTED })
    this.sessionMetaByTopic.delete(topic)
    this.topicByPeerPublicKey.delete(peer.publicKey)
  }

  private async handleChangeAccountRequest(
    signClient: SignClientInstance,
    changeReq: ChangeAccountRequest,
    peer?: ExtendedWalletConnectPairingRequest
  ): Promise<void> {
    if (changeReq.walletType === 'abstracted_account') {
      throw new Error('WalletConnect sessions do not support abstracted account switches')
    }
    const topic = this.resolveTopicForPeer(signClient, peer)
    if (!topic) {
      throw new Error('No active WalletConnect session for peer')
    }
    const address =
      changeReq.address ??
      (changeReq.publicKey ? await getAddressFromPublicKey(changeReq.publicKey) : undefined)
    if (!address) {
      throw new Error('ChangeAccountRequest must include an address or publicKey')
    }
    await this.updateSessionAccounts(
      topic,
      [
        {
          network: changeReq.network.type,
          address,
          ...(changeReq.publicKey ? { publicKey: changeReq.publicKey } : {})
        }
      ],
      changeReq.scopes
    )
  }

  private resolveTopicForPeer(
    signClient: SignClientInstance,
    peer?: ExtendedWalletConnectPairingRequest
  ): string | undefined {
    if (!peer) {
      return undefined
    }
    const cached = this.topicByPeerPublicKey.get(peer.publicKey)
    if (cached && !this.closedTopics.has(cached)) {
      return cached
    }
    const session = signClient.session
      .getAll()
      .find(
        (entry) => entry.peer?.publicKey === peer.publicKey && !this.closedTopics.has(entry.topic)
      )
    if (session) {
      this.topicByPeerPublicKey.set(peer.publicKey, session.topic)

      return session.topic
    }

    return undefined
  }

  /**
   * Sends the accounts of a session to the dApp. Resolves once the relay has the update, which can
   * be before the dApp has it. Rejects if the relay does not confirm the update or the session ends
   * first. SignClient may still send an unconfirmed update when its relay connection returns.
   */
  public updateSessionAccounts(
    topic: string,
    accounts: readonly WalletConnectAccountEntry[],
    scopes?: readonly PermissionScope[]
  ): Promise<void> {
    const generation = this.generation
    // One update at a time. When a publish fails, SignClient restores the namespaces it found when
    // that update started, and those can come from another update that failed too.
    const send = () => this.sendSessionAccounts(generation, topic, accounts, scopes)
    const update = this.sessionUpdates.get(topic)?.then(send) ?? send()
    const settled = update.catch(() => undefined)
    this.sessionUpdates.set(topic, settled)

    return update.finally(() => {
      if (this.sessionUpdates.get(topic) === settled) {
        this.sessionUpdates.delete(topic)
      }
    })
  }

  private async sendSessionAccounts(
    generation: number,
    topic: string,
    accounts: readonly WalletConnectAccountEntry[],
    scopes?: readonly PermissionScope[]
  ): Promise<void> {
    // The caller stores the account when this resolves, so an ended session must reject.
    const assertSessionOpen = () => {
      if (generation !== this.generation || this.closedTopics.has(topic)) {
        throw new Error('The WalletConnect session ended before the update was sent')
      }
    }
    assertSessionOpen()
    const signClient = await this.ensureSignClient()
    assertSessionOpen()
    const meta = await this.getOrBuildSessionMeta(signClient, topic)
    assertSessionOpen()
    const formattedAccounts = formatNamespaceAccounts(accounts, meta.hasBeaconSdkVersion)
    const methods = scopes ? getGrantedMethods(scopes) : meta.methods
    const namespaces = {
      [TEZOS_NAMESPACE]: {
        accounts: formattedAccounts,
        methods,
        events: meta.events
      }
    }
    // update() rejects namespaces that drop a chain or method the dApp required when it paired.
    // A missing, expired or keyless session still goes to update(), which reports it and cleans up.
    const nonConforming = getNonConformingUpdateReason(signClient, topic, namespaces)
    if (nonConforming) {
      throw new WalletConnectPairingRequiredError(topic, nonConforming)
    }

    const getNamespaces = () =>
      signClient.session.getAll().find((entry) => entry.topic === topic)?.namespaces
    const previous = getNamespaces()
    // Do not wait for acknowledged(). The relay keeps the update for a dApp that is offline, so the
    // dApp may still apply it after acknowledged() gave up. SignClient also loses an answer that
    // arrives before update() returns, and acknowledged() then waits five minutes for nothing.
    await signClient.update({ topic, namespaces })
    // update() also returns normally when the relay did not take the message. It then restores the
    // previous namespaces.
    const current = getNamespaces()
    if (!current || current === previous) {
      throw new Error('The relay did not confirm the WalletConnect session update')
    }
    if (scopes && generation === this.generation && !this.closedTopics.has(topic)) {
      meta.methods = methods
    }
  }

  /**
   * Whether a permission response selects the network a pending proposal asked for.
   * WalletClient checks this before it stores the permission.
   */
  public grantsProposalNetwork(id: string, network: NetworkType): boolean {
    const pending = this.pendingByBeaconId.get(id)

    return pending?.kind !== 'proposal' || isConsentedNetwork(pending, network)
  }

  private async ensureSignClient(): Promise<SignClientInstance> {
    if (this.signClient) {
      return this.signClient
    }
    if (!this.initPromise) {
      const options: SignClientTypes.Options = {
        ...this.wcOptions,
        metadata: this.wcOptions.metadata ?? {
          name: this.name,
          description: this.name,
          url: this.appUrl ?? '',
          icons: this.iconUrl ? [this.iconUrl] : []
        }
      }
      const initialization = initWalletConnectSignClient(options)
        .then((client) => {
          if (this.initPromise === initialization) {
            this.signClient = client
          }

          return client
        })
        .catch((error: unknown) => {
          if (this.initPromise === initialization) {
            this.initPromise = undefined
          }
          throw error
        })
      this.initPromise = initialization
    }

    return this.initPromise
  }

  private attachSignClientListeners(signClient: SignClientInstance): void {
    if (this.listenersAttached) {
      return
    }
    signClient.on('session_proposal', this.onSessionProposalBound)
    signClient.on('session_request', this.onSessionRequestBound)
    signClient.on('session_delete', this.onSessionDeleteBound)
    signClient.on('session_expire', this.onSessionExpireBound)
    this.listenersAttached = true
  }

  private detachSignClientListeners(signClient: SignClientInstance): void {
    signClient.off('session_proposal', this.onSessionProposalBound)
    signClient.off('session_request', this.onSessionRequestBound)
    signClient.off('session_delete', this.onSessionDeleteBound)
    signClient.off('session_expire', this.onSessionExpireBound)
    this.listenersAttached = false
  }

  private async rejectUnsupportedRequiredProposal(
    proposalId: number,
    generation: number,
    requiredTezos?: ProposalTypes.BaseRequiredNamespace
  ): Promise<boolean> {
    const unsupportedRequired = (requiredTezos?.methods ?? []).filter(
      (method) => !DEFAULT_METHODS.includes(method)
    )
    if (unsupportedRequired.length === 0) {
      return false
    }
    const signClient = await this.ensureSignClient()
    if (generation === this.generation) {
      await signClient.reject({
        id: proposalId,
        reason: {
          code: WC_UNSUPPORTED_METHODS,
          message: `Unsupported required methods: ${unsupportedRequired.join(', ')}`
        }
      })
    }

    return true
  }

  /**
   * One permission response grants one network, so a proposal that requires several chains
   * cannot be met. Reject it before the wallet application is prompted.
   */
  private async rejectMultipleRequiredChains(
    { id, params }: SignClientTypes.EventArguments['session_proposal'],
    generation: number
  ): Promise<boolean> {
    const required = uniqueStrings(params.requiredNamespaces?.[TEZOS_NAMESPACE]?.chains ?? [])
    if (required.length <= 1) {
      return false
    }
    const signClient = await this.ensureSignClient()
    if (generation === this.generation) {
      await signClient.reject({ id, reason: WC_UNSUPPORTED_CHAINS })
    }

    return true
  }

  /** Reject a proposal that no permission response can satisfy, before the wallet app sees it. */
  private async rejectUnsatisfiableProposal(
    event: SignClientTypes.EventArguments['session_proposal'],
    generation: number
  ): Promise<boolean> {
    return (
      (await this.rejectMultipleRequiredChains(event, generation)) ||
      this.rejectUnsupportedRequiredProposal(
        event.id,
        generation,
        event.params.requiredNamespaces?.[TEZOS_NAMESPACE]
      )
    )
  }

  private async handleSessionProposal(
    event: SignClientTypes.EventArguments['session_proposal']
  ): Promise<void> {
    const generation = this.generation
    const { id: proposalId, params } = event
    const proposer = params.proposer
    const senderId = await getSenderId(proposer.publicKey)
    if (generation !== this.generation) {
      return
    }
    if (await this.rejectUnsatisfiableProposal(event, generation)) {
      return
    }
    const beaconId = `wc-proposal-${proposalId}`

    const requiredTezos = params.requiredNamespaces?.[TEZOS_NAMESPACE]
    const optionalTezos = params.optionalNamespaces?.[TEZOS_NAMESPACE]
    const hasBeaconSdkVersion = Boolean(params.sessionProperties?.beacon_sdk_version)

    const pending: PendingProposal = {
      kind: 'proposal',
      approval: { kind: 'pending' },
      proposalId,
      proposerPublicKey: proposer.publicKey,
      senderId,
      requiredTezos,
      optionalTezos,
      hasBeaconSdkVersion,
      correlatedAcknowledgements: proposalOffersAcknowledgements(params)
    }
    this.pendingByBeaconId.set(beaconId, pending)

    const admitted = await this.addPairingPeer(
      new ExtendedWalletConnectPairingRequest(
        beaconId,
        proposer.metadata.name,
        proposer.publicKey,
        '2',
        senderId,
        '',
        proposer.metadata.icons?.[0],
        proposer.metadata.url
      ),
      () => generation === this.generation,
      () => true
    )
    if (!admitted) {
      if (this.pendingByBeaconId.get(beaconId) === pending) {
        this.pendingByBeaconId.delete(beaconId)
      }

      return
    }

    const chains = uniqueStrings([
      ...(requiredTezos?.chains ?? []),
      ...(optionalTezos?.chains ?? [])
    ])
    const methods = uniqueStrings([
      ...(requiredTezos?.methods ?? []),
      ...(optionalTezos?.methods ?? [])
    ])
    const networkType = parseNetworkType(chains[0])

    const permissionRequest: PermissionRequest = {
      id: beaconId,
      version: '2',
      senderId,
      type: BeaconMessageType.PermissionRequest,
      appMetadata: {
        senderId,
        name: proposer.metadata.name,
        icon: proposer.metadata.icons?.[0]
      },
      network: { type: networkType },
      scopes: extractScopesFromMethods(methods)
    }

    const context: ConnectionContext = {
      origin: Origin.WALLETCONNECT,
      id: proposer.publicKey
    }
    const serialized = await this.serializer.serialize(permissionRequest)
    if (generation === this.generation && this.pendingByBeaconId.get(beaconId) === pending) {
      await this.notifyListeners(serialized, context)
    }
  }

  private async handleSessionRequest(
    event: SignClientTypes.EventArguments['session_request']
  ): Promise<void> {
    const generation = this.generation
    const { id: wcRequestId, topic, params } = event
    const isCurrent = () => generation === this.generation && !this.closedTopics.has(topic)
    if (!isCurrent()) {
      return
    }
    const dedupeKey = `${topic}:${wcRequestId}`
    if (this.seenSessionRequests.has(dedupeKey)) {
      return
    }
    this.seenSessionRequests.add(dedupeKey)
    if (this.seenSessionRequests.size > MAX_SEEN_SESSION_REQUESTS) {
      const oldest = this.seenSessionRequests.values().next().value
      if (oldest !== undefined) {
        this.seenSessionRequests.delete(oldest)
      }
    }

    const signClient = await this.ensureSignClient()
    if (!isCurrent()) {
      return
    }
    const session = signClient.session.get(topic)
    if (!session) {
      return
    }

    const meta = await this.getOrBuildSessionMeta(signClient, topic, session)
    const method = params.request.method
    if (!DEFAULT_METHODS.includes(method) || !meta.methods.includes(method)) {
      await this.respondMethodError(signClient, topic, wcRequestId, method, isCurrent)

      return
    }
    const beaconId = await generateGUID()

    if (!isCurrent()) {
      return
    }
    this.pendingByBeaconId.set(beaconId, {
      kind: 'request',
      wcRequestId,
      topic,
      chainId: params.chainId,
      method,
      acknowledgement: requestAcknowledgement(
        meta,
        isRecord(params.request.params) ? params.request.params : {}
      ),
      senderId: meta.senderId
    })

    const beaconMessage = buildSessionBeaconMessage(
      beaconId,
      meta,
      session,
      params.chainId,
      params.request
    )

    if (!beaconMessage) {
      this.pendingByBeaconId.delete(beaconId)
      await this.respondMethodError(signClient, topic, wcRequestId, method, isCurrent)

      return
    }

    const context: ConnectionContext = {
      origin: Origin.WALLETCONNECT,
      id: meta.peerPublicKey
    }
    const serialized = await this.serializer.serialize(beaconMessage)
    if (isCurrent() && this.pendingByBeaconId.has(beaconId)) {
      await this.notifyListeners(serialized, context)
    }
  }

  /**
   * Answer a request for a method this adapter does not implement (-32601) or the session did
   * not grant (3001). The data field carries the Beacon error type, so a Beacon dApp reports
   * UNKNOWN_ERROR or NOT_GRANTED_ERROR instead of ABORTED_ERROR.
   */
  private async respondMethodError(
    signClient: SignClientInstance,
    topic: string,
    wcRequestId: number,
    method: string,
    isCurrent: () => boolean
  ): Promise<void> {
    if (!isCurrent()) {
      return
    }
    const implemented = DEFAULT_METHODS.includes(method)
    const { data } = serializeBeaconErrorToJsonRpcError(
      implemented ? BeaconErrorType.NOT_GRANTED_ERROR : BeaconErrorType.UNKNOWN_ERROR
    )
    await signClient.respond({
      topic,
      response: {
        id: wcRequestId,
        jsonrpc: '2.0',
        error: implemented
          ? { code: WC_UNAUTHORIZED_METHOD, message: `Unauthorized method: ${method}`, data }
          : { code: JSON_RPC_METHOD_NOT_FOUND, message: `Unsupported method: ${method}`, data }
      }
    })
  }

  /**
   * Whether answering the pending proposal `id` with these scopes rejects the proposal, because
   * the scopes do not cover a method the dApp requires. WalletClient asks before it stores the
   * permission, so a rejected proposal does not replace an existing one.
   */
  public willRejectProposal(id: string, scopes: readonly PermissionScope[]): boolean {
    const pending = this.pendingByBeaconId.get(id)

    return (
      pending?.kind === 'proposal' &&
      pending.approval.kind === 'pending' &&
      ungrantedMethods(pending, new Set(getGrantedMethods(scopes))).length > 0
    )
  }

  private async respondToProposal(
    signClient: SignClientInstance,
    pending: PendingProposal,
    deserialized: Record<string, unknown>,
    isCurrent: () => boolean
  ): Promise<void> {
    if (pending.approval.kind === 'approved') {
      return pending.approval.completion
    }
    if (deserialized.type === BeaconMessageType.Error) {
      const errorResponse = deserialized as unknown as ErrorResponse
      await signClient.reject({
        id: pending.proposalId,
        reason: serializeBeaconErrorToJsonRpcError(errorResponse.errorType, errorResponse.errorData)
      })

      return
    }

    if (deserialized.type !== BeaconMessageType.PermissionResponse) {
      return
    }

    const permResponse = deserialized as unknown as PermissionResponse
    const approvalPayload = await buildProposalApprovalPayload(pending, permResponse)

    if (!isCurrent()) {
      return
    }
    if (approvalPayload.kind === 'reject') {
      await signClient.reject({
        id: pending.proposalId,
        reason: approvalPayload.reason
      })
      for (const [id, entry] of this.pendingByBeaconId) {
        if (entry === pending) {
          this.pendingByBeaconId.delete(id)
        }
      }
      throw new WalletConnectProposalRejectedError(approvalPayload.reason.message)
    }

    const { accounts, methods, events, sessionProperties } = approvalPayload
    const { topic, acknowledged } = await signClient.approve({
      id: pending.proposalId,
      namespaces: {
        [TEZOS_NAMESPACE]: {
          accounts,
          methods,
          events
        }
      },
      ...(sessionProperties ? { sessionProperties } : {})
    })
    const completion = (async () => {
      await acknowledged()
      if (!isCurrent() || this.closedTopics.has(topic)) {
        return
      }
      this.sessionMetaByTopic.set(topic, {
        topic,
        peerPublicKey: pending.proposerPublicKey,
        senderId: pending.senderId,
        hasBeaconSdkVersion: pending.hasBeaconSdkVersion,
        correlatedAcknowledgements: pending.correlatedAcknowledgements,
        methods,
        events
      })
      this.topicByPeerPublicKey.set(pending.proposerPublicKey, topic)
    })()
    // Approval is committed. An acknowledgement failure must never approve again.
    pending.approval = { kind: 'approved', topic, completion }
    if (this.closedTopics.has(topic)) {
      this.clearTopic(topic)
    }
    await completion
  }

  private async respondToSessionRequest(
    signClient: SignClientInstance,
    pending: PendingSessionRequest,
    deserialized: Record<string, unknown>,
    isCurrent: () => boolean
  ): Promise<void> {
    if (deserialized.type === BeaconMessageType.Error) {
      const errorResponse = deserialized as unknown as ErrorResponse
      await signClient.respond({
        topic: pending.topic,
        response: {
          id: pending.wcRequestId,
          jsonrpc: '2.0',
          error: serializeBeaconErrorToJsonRpcError(
            errorResponse.errorType,
            errorResponse.errorData
          )
        }
      })

      return
    }

    if (deserialized.type === BeaconMessageType.PermissionResponse) {
      const permResponse = deserialized as unknown as PermissionResponse
      const publicKey = 'publicKey' in permResponse ? permResponse.publicKey : undefined
      const address =
        'address' in permResponse && typeof permResponse.address === 'string'
          ? permResponse.address
          : publicKey
            ? await getAddressFromPublicKey(publicKey)
            : ''

      if (!isCurrent()) {
        return
      }
      await signClient.respond({
        topic: pending.topic,
        response: {
          id: pending.wcRequestId,
          jsonrpc: '2.0',
          result: [{ algo: 'ed25519', address, pubkey: publicKey ?? '' }]
        }
      })

      return
    }

    if (deserialized.type === BeaconMessageType.OperationResponse) {
      const opResponse = deserialized as unknown as OperationResponse
      await signClient.respond({
        topic: pending.topic,
        response: {
          id: pending.wcRequestId,
          jsonrpc: '2.0',
          result: { operationHash: opResponse.transactionHash }
        }
      })

      return
    }

    if (deserialized.type === BeaconMessageType.SignPayloadResponse) {
      const signResponse = deserialized as unknown as SignPayloadResponse
      await signClient.respond({
        topic: pending.topic,
        response: {
          id: pending.wcRequestId,
          jsonrpc: '2.0',
          result: { signature: signResponse.signature }
        }
      })
    }
  }

  private clearTopic(topic: string): void {
    this.closedTopics.add(topic)
    for (const [id, pending] of this.pendingByBeaconId) {
      if (
        (pending.kind === 'request' && pending.topic === topic) ||
        (pending.kind === 'proposal' &&
          pending.approval.kind === 'approved' &&
          pending.approval.topic === topic)
      ) {
        this.pendingByBeaconId.delete(id)
      }
    }
  }

  private async handleSessionClosed(topic: string): Promise<void> {
    this.clearTopic(topic)
    const generation = this.generation
    const meta = this.sessionMetaByTopic.get(topic)
    let senderId = meta?.senderId
    let peerPublicKey = meta?.peerPublicKey

    if (!senderId && this.signClient) {
      const session = this.signClient.session.get(topic)
      if (session) {
        peerPublicKey = session.peer.publicKey
        senderId = await getSenderId(session.peer.publicKey)
      }
    }

    if (generation !== this.generation) {
      return
    }
    this.sessionMetaByTopic.delete(topic)
    if (peerPublicKey) {
      this.topicByPeerPublicKey.delete(peerPublicKey)
    }

    if (!senderId) {
      return
    }

    const disconnectMessage: DisconnectMessage = {
      id: await generateGUID(),
      version: '2',
      senderId,
      type: BeaconMessageType.Disconnect
    }

    const serialized = await this.serializer.serialize(disconnectMessage)
    if (generation === this.generation) {
      await this.notifyListeners(serialized, {
        origin: Origin.WALLETCONNECT,
        id: peerPublicKey ?? senderId
      })
    }
  }

  private async getOrBuildSessionMeta(
    signClient: SignClientInstance,
    topic: string,
    sessionOverride?: SessionTypes.Struct
  ): Promise<SessionPeerMetadata> {
    const generation = this.generation
    const existing = this.sessionMetaByTopic.get(topic)
    if (existing) {
      return existing
    }

    const session = sessionOverride ?? signClient.session.get(topic)
    const tezosNamespace = session?.namespaces?.[TEZOS_NAMESPACE]
    const peerPublicKey = session?.peer.publicKey ?? topic
    const senderId = await getSenderId(peerPublicKey)
    const meta: SessionPeerMetadata = {
      topic,
      peerPublicKey,
      senderId,
      hasBeaconSdkVersion: includesPublicKeys(session),
      methods: tezosNamespace?.methods ?? DEFAULT_METHODS,
      events: tezosNamespace?.events ?? DEFAULT_EVENTS,
      correlatedAcknowledgements: sessionAcceptsAcknowledgements(session)
    }
    if (generation === this.generation && !this.closedTopics.has(topic)) {
      this.sessionMetaByTopic.set(topic, meta)
      this.topicByPeerPublicKey.set(peerPublicKey, topic)
    }

    return meta
  }
}
