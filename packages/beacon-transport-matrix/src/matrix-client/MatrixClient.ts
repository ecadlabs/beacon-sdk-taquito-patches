import { Storage } from '@ecadlabs/beacon-types'
import { Logger } from '@ecadlabs/beacon-core'
import { ExposedPromise } from '@ecadlabs/beacon-utils'
import { MatrixClientStore } from './MatrixClientStore'
import { MatrixHttpClient } from './MatrixHttpClient'
import { MatrixRoom, MatrixRoomStatus } from './models/MatrixRoom'
import { MatrixMessageType } from './models/MatrixMessage'
import { MatrixRoomService } from './services/MatrixRoomService'
import { MatrixUserService } from './services/MatrixUserService'
import { MatrixEventService } from './services/MatrixEventService'
import { MatrixSyncResponse } from './models/api/MatrixSync'
import { createSyncFilter } from './MatrixSyncFilter'
import { MatrixClientEventEmitter } from './MatrixClientEventEmitter'
import { MatrixClientEventType, MatrixClientEvent } from './models/MatrixClientEvent'

const logger = new Logger('MatrixClient')

interface MatrixClientOptions {
  baseUrl: string
  storage: Storage
}

interface MatrixLoginConfig {
  id: string
  password: string | (() => Promise<string>)
  deviceId: string
}

const IMMEDIATE_POLLING_RETRIES = 3
const RETRY_INTERVAL = 5000
// Cap for the backoff this client chooses after failed renewals.
const MAX_RENEWAL_BACKOFF_MS = 300_000
// Upper bound for a wait the server asks for. Synapse asks for about 321 s after repeated logins.
const MAX_RETRY_AFTER_MS = 3_600_000
// How long the relay may hold an idle /sync. Some NATs forget a TCP connection after 60 idle
// seconds and drop the reply to a longer poll without a reset, so the client would only notice
// at its own timeout, which adds a 10 second grace.
const LONG_POLL_TIMEOUT_MS = 55_000
// The hold to use once something on the way to the relay turns out to end longer polls.
const SHORT_LONG_POLL_TIMEOUT_MS = 30_000
const MIN_WAKE_SYNC_AGE_MS = 1000

const getMatrixErrorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'errcode' in error) {
    const errcode = (error as { errcode?: unknown }).errcode

    return typeof errcode === 'string' ? errcode : undefined
  }

  return undefined
}

const isRateLimited = (error: unknown): boolean =>
  getMatrixErrorCode(error) === 'M_LIMIT_EXCEEDED' ||
  (typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 429)

const positiveMs = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

/**
 * Read the server's retry hint from a raw Matrix error body (`retry_after_ms`) or from a
 * request error that carries it as `retryAfterMs` and keeps the body in `body`.
 */
const getRetryAfterMs = (error: unknown): number | undefined => {
  if (typeof error !== 'object' || error === null) {
    return undefined
  }
  const fields = error as { retryAfterMs?: unknown; retry_after_ms?: unknown; body?: unknown }
  const body =
    typeof fields.body === 'object' && fields.body !== null
      ? (fields.body as { retry_after_ms?: unknown })
      : undefined
  const hint =
    positiveMs(fields.retryAfterMs) ??
    positiveMs(fields.retry_after_ms) ??
    positiveMs(body?.retry_after_ms)

  return hint === undefined ? undefined : Math.min(hint, MAX_RETRY_AFTER_MS)
}

const RENEWAL_FAILED_SYMBOL = Symbol('MatrixRenewalFailed')

interface RenewalFailedMarker {
  readonly [RENEWAL_FAILED_SYMBOL]: true
  readonly cause: unknown
}

const isRenewalFailedMarker = (error: unknown): error is RenewalFailedMarker =>
  typeof error === 'object' && error !== null && RENEWAL_FAILED_SYMBOL in error

const computeRetryDelayMs = (
  isRenewalFailure: boolean,
  consecutiveRenewalFailures: number,
  cause: unknown
): number | undefined => {
  const rateLimited = isRateLimited(cause)
  const serverDelay = (rateLimited ? getRetryAfterMs(cause) : undefined) ?? 0

  if (isRenewalFailure) {
    const expBackoff = Math.min(
      RETRY_INTERVAL * Math.pow(2, consecutiveRenewalFailures - 1),
      MAX_RENEWAL_BACKOFF_MS
    )

    return Math.max(expBackoff, serverDelay)
  }

  return rateLimited ? Math.max(RETRY_INTERVAL, serverDelay) : undefined
}

const renewalFailure = (cause: unknown): RenewalFailedMarker => ({
  [RENEWAL_FAILED_SYMBOL]: true,
  cause
})

interface ActiveSyncAttempt {
  controller: AbortController
  accessToken: string
  startedAt: number
  canAbortOnWake: boolean
  abortedByWake: boolean
  abortedForRenewal: boolean
}

const WAKE_REFRESH_SENTINEL = Symbol('MatrixWakeRefresh')

export type MatrixHealthTransition =
  { health: 'degraded'; reason: 'sync_failing' } | { health: 'ok' } | { reason: 'token_renewed' }

/**
 * The matrix client used to connect to the matrix network
 */
export class MatrixClient {
  private isActive: boolean = true
  private session: number = 0
  private cancelStartup: (() => void) | undefined
  private pollingRetry:
    { timer: ReturnType<typeof setTimeout>; complete: () => void; wakeable: boolean } | undefined
  private activeSync: ActiveSyncAttempt | undefined
  private longPollTimeoutMs = LONG_POLL_TIMEOUT_MS
  private droppedLongPolls = 0
  private cleanupWakeListeners: (() => void) | undefined
  private _isReady: ExposedPromise<void> = this.createReadiness()
  private txnIdLock: Promise<void> = Promise.resolve()
  private healthListener?: (event: MatrixHealthTransition) => void | Promise<void>
  private deactivatedListener?: () => void | Promise<void>

  public onHealthTransition(
    listener: (event: MatrixHealthTransition) => void | Promise<void>
  ): void {
    this.healthListener = listener
  }

  /**
   * Set the listener that runs when a token renewal after startup fails with
   * `M_USER_DEACTIVATED`. The client has stopped polling by then and does not log in again.
   * During startup `start()` rejects with the error instead. One listener per client: a later
   * call replaces the earlier one.
   */
  public onAccountDeactivated(listener: () => void | Promise<void>): void {
    this.deactivatedListener = listener
  }

  constructor(
    private readonly store: MatrixClientStore,
    private readonly eventEmitter: MatrixClientEventEmitter,
    private readonly userService: MatrixUserService,
    private readonly roomService: MatrixRoomService,
    private readonly eventService: MatrixEventService,
    private readonly httpClient: MatrixHttpClient
  ) {
    this.store.onStateChanged((oldState, newState, stateChange) => {
      this.eventEmitter.onStateChanged(oldState, newState, stateChange)
    }, 'rooms')
  }

  private syncFilter: { userId: string; id: string } | undefined
  private syncFilterUpload: Promise<void> | undefined

  /**
   * Create a matrix client based on the options provided
   *
   * @param config
   */
  public static create(config: MatrixClientOptions): MatrixClient {
    const store = new MatrixClientStore(config.storage)
    const eventEmitter = new MatrixClientEventEmitter()

    const httpClient = new MatrixHttpClient(config.baseUrl)

    const accountService = new MatrixUserService(httpClient)
    const roomService = new MatrixRoomService(httpClient)
    const eventService = new MatrixEventService(httpClient)

    return new MatrixClient(
      store,
      eventEmitter,
      accountService,
      roomService,
      eventService,
      httpClient
    )
  }

  /**
   * Return all the rooms we are currently part of
   */
  public get joinedRooms(): Promise<MatrixRoom[]> {
    return this.isConnected().then(() =>
      Object.values(this.store.get('rooms')).filter(
        (room) => room.status === MatrixRoomStatus.JOINED
      )
    )
  }

  /**
   * Return all the rooms to which we have received invitations
   */
  public get invitedRooms(): Promise<MatrixRoom[]> {
    return this.isConnected().then(() =>
      Object.values(this.store.get('rooms')).filter(
        (room) => room.status === MatrixRoomStatus.INVITED
      )
    )
  }

  /**
   * Return all the rooms that we left
   */
  public get leftRooms(): Promise<MatrixRoom[]> {
    return this.isConnected().then(() =>
      Object.values(this.store.get('rooms')).filter((room) => room.status === MatrixRoomStatus.LEFT)
    )
  }

  /**
   * Initiate the connection to the matrix node and log in
   *
   * @param user
   */
  public start(user: MatrixLoginConfig): Promise<void> {
    this.cancelStartup?.()
    this.clearPollingRetry()
    this.abortActiveSync()
    const session = ++this.session
    this.isActive = true
    this.registerWakeListeners()
    if (this._isReady.isSettled()) {
      this._isReady = this.createReadiness()
    }
    const ready = this._isReady
    const isCurrent = (): boolean => this.isActive && session === this.session

    return new Promise<void>((resolve, reject) => {
      let settled = false
      const rejectStartup = (error: unknown, cancelRef?: () => void): void => {
        if (!settled) {
          settled = true
          if (cancelRef && this.cancelStartup === cancelRef) {
            this.cancelStartup = undefined
          }
          ready.reject(error)
          reject(error)
        }
      }
      const cancel = (): void =>
        rejectStartup(new DOMException('Matrix startup cancelled', 'AbortError'), cancel)
      const rejectWithCancel = (error: unknown): void => rejectStartup(error, cancel)
      this.cancelStartup = cancel
      const login = async (): Promise<void> => {
        if (!isCurrent()) {
          return
        }
        const password = typeof user.password === 'function' ? await user.password() : user.password
        if (!isCurrent()) {
          return
        }
        const response = await this.userService.login(user.id, password, user.deviceId)
        if (!isCurrent()) {
          return
        }
        await this.store.update({ accessToken: response.access_token, userId: response.user_id })
        if (isCurrent()) {
          this.prepareSyncFilter(response.user_id, isCurrent)
        }
      }

      const initialize = async (): Promise<void> => {
        let degraded = false
        await login()
        if (!isCurrent()) {
          return
        }
        this.poll(
          0,
          session,
          () => settled,
          login,
          async (pollingResponse: MatrixSyncResponse) => {
            if (!isCurrent()) {
              return
            }
            const wasSettled = settled
            await this.store.update({
              isRunning: true,
              syncToken: pollingResponse.next_batch,
              pollingTimeout: this.longPollTimeoutMs,
              pollingRetries: 0,
              rooms: MatrixRoom.fromSync(pollingResponse.rooms)
            })
            if (!isCurrent()) {
              return
            }
            if (!settled) {
              settled = true
              if (this.cancelStartup === cancel) {
                this.cancelStartup = undefined
              }
              ready.resolve()
              resolve()
            } else if (wasSettled && degraded) {
              degraded = false
              await this.healthListener?.({ health: 'ok' })
            }
          },
          async (error, options) => {
            if (!isCurrent()) {
              return
            }
            const wasSettled = settled
            rejectWithCancel(error)
            const nextRetries = this.store.get('pollingRetries') + 1
            await this.store.update({
              isRunning: false,
              pollingRetries: nextRetries
            })
            if (!isCurrent()) {
              return
            }
            if (
              wasSettled &&
              !degraded &&
              (options?.forceDegraded || nextRetries >= IMMEDIATE_POLLING_RETRIES)
            ) {
              degraded = true
              await this.healthListener?.({ health: 'degraded', reason: 'sync_failing' })
            }
          }
        ).catch(rejectWithCancel)
      }
      initialize().catch((error) => {
        if (isCurrent()) {
          this.cleanupWakeListeners?.()
        }
        rejectWithCancel(error)
      })
    })
  }

  public async isConnected(): Promise<void> {
    return this._isReady.promise
  }

  /**
   * Upload the Beacon sync filter for this user in the background. Syncs started before the
   * upload completes, or after it fails, run unfiltered.
   */
  private prepareSyncFilter(userId: string | undefined, isCurrent: () => boolean): void {
    if (!userId || this.syncFilter?.userId === userId || this.syncFilterUpload) {
      return
    }
    const upload = this.requiresAuthorization('filter', (accessToken) =>
      this.eventService.createFilter(accessToken, userId, createSyncFilter(userId))
    )
      .then((id) => {
        if (isCurrent() && typeof id === 'string' && id.length > 0) {
          this.syncFilter = { userId, id }
        }
      })
      .catch((error: unknown) => {
        if (isCurrent()) {
          logger.warn('prepareSyncFilter', 'syncing without a filter', error)
        }
      })
      .finally(() => {
        // An upload from a stopped session must not clear the marker of the current one.
        if (this.syncFilterUpload === upload) {
          this.syncFilterUpload = undefined
        }
      })
    this.syncFilterUpload = upload
  }

  /**
   * Stop all running requests
   */
  public async stop(): Promise<void> {
    logger.log(`MATRIX CLIENT STOPPED`)
    this.isActive = false
    this.cleanupWakeListeners?.()
    this.cancelStartup?.()
    ++this.session
    // The next start uploads its own filter, even if this session's upload has not settled.
    this.syncFilter = undefined
    this.syncFilterUpload = undefined
    this.clearPollingRetry()
    this.abortActiveSync()
    this._isReady.reject(new DOMException('Matrix client stopped', 'AbortError'))
    this._isReady = this.createReadiness()

    try {
      await this.httpClient.cancelAllRequests()
    } finally {
      await this.store
        .update({ isRunning: false })
        .catch((error) => logger.error('stop', 'failed to update stopped state', error))
      // P2P reset deletes preserved state after stop; older writes must settle first.
      await this.store.flush()
    }
  }

  /**
   * Subscribe to new matrix events
   *
   * @param event
   * @param listener
   */
  public subscribe<T extends MatrixClientEventType>(
    event: T,
    listener: (event: MatrixClientEvent<T>) => void
  ): void {
    this.eventEmitter.on(event, listener)
  }

  /**
   * Unsubscribe from matrix events
   *
   * @param event
   * @param listener
   */
  public unsubscribe<T extends MatrixClientEventType>(
    event: T,
    listener: (clientEvent: MatrixClientEvent<T>) => void
  ): void {
    if (listener) {
      this.eventEmitter.removeListener(event, listener)
    }
  }

  /**
   * Unsubscribe from all matrix events of this type
   *
   * @param event
   * @param listener
   */
  public unsubscribeAll(event: MatrixClientEventType): void {
    this.eventEmitter.removeListener(event)
  }

  public async getRoomById(id: string): Promise<MatrixRoom> {
    await this.isConnected()

    return this.store.getRoom(id)
  }

  /**
   * Create a private room with the supplied members
   *
   * @param members Members that will be in the room
   */
  public async createTrustedPrivateRoom(...members: string[]): Promise<string> {
    await this.isConnected()

    return this.requiresAuthorization('createRoom', async (accessToken) => {
      const response = await this.roomService.createRoom(accessToken, {
        room_version: '5',
        invite: members,
        preset: 'public_chat',
        is_direct: true
      })

      return response.room_id
    })
  }

  /**
   * Invite user to rooms
   *
   * @param user The user to be invited
   * @param roomsOrIds The rooms the user will be invited to
   */
  public async inviteToRooms(user: string, ...roomsOrIds: string[] | MatrixRoom[]): Promise<void> {
    await this.isConnected()

    await this.requiresAuthorization('invite', (accessToken) =>
      Promise.all(
        roomsOrIds.map((roomOrId) => {
          const room = this.store.getRoom(roomOrId)

          return this.roomService
            .inviteToRoom(accessToken, user, room)
            .catch((error) => logger.warn('inviteToRooms', error))
        })
      )
    )
  }

  /**
   * Join rooms
   *
   * @param roomsOrIds
   */
  public async joinRooms(...roomsOrIds: string[] | MatrixRoom[]): Promise<void> {
    await this.isConnected()

    await this.requiresAuthorization('join', (accessToken) =>
      Promise.all(
        roomsOrIds.map((roomOrId) => {
          const room = this.store.getRoom(roomOrId)

          return this.roomService.joinRoom(accessToken, room)
        })
      )
    )
  }

  /**
   * Send a text message
   *
   * @param roomOrId
   * @param message
   */
  public async sendTextMessage(roomId: string, message: string): Promise<void> {
    await this.isConnected()

    await this.requiresAuthorization('send', async (accessToken) => {
      const txnId = await this.createTxnId()

      // Stop may run while the transaction ID is being persisted.
      if (!this.isActive) {
        throw new DOMException('Matrix client stopped', 'AbortError')
      }

      return this.eventService.sendMessage(
        accessToken,
        roomId,
        {
          msgtype: MatrixMessageType.TEXT,
          body: message
        },
        txnId
      )
    })
  }

  private createReadiness(): ExposedPromise<void> {
    const ready = new ExposedPromise<void>()
    // Startup can fail before a caller begins waiting for connection readiness.
    ready.promise.catch(() => undefined)

    return ready
  }

  private clearPollingRetry(): void {
    const retry = this.pollingRetry
    this.pollingRetry = undefined
    if (retry) {
      clearTimeout(retry.timer)
      retry.complete()
    }
  }

  private abortActiveSync(): void {
    const active = this.activeSync
    this.activeSync = undefined
    if (active) {
      active.controller.abort(new DOMException('Matrix sync cancelled', 'AbortError'))
    }
  }

  private handleWakeTrigger(): void {
    if (!this.isActive) {
      return
    }
    if (this.pollingRetry?.wakeable) {
      this.clearPollingRetry()
    }
    const active = this.activeSync
    if (
      active &&
      active.canAbortOnWake &&
      !active.controller.signal.aborted &&
      Date.now() - active.startedAt >= MIN_WAKE_SYNC_AGE_MS
    ) {
      active.abortedByWake = true
      active.controller.abort(new DOMException('Matrix sync refreshed on wake', 'AbortError'))
    }
  }

  /**
   * Called when a request other than /sync finds `refusedToken` refused. Renewal runs in the sync
   * loop, which may be waiting on a /sync the relay holds for up to `LONG_POLL_TIMEOUT_MS`. End that
   * /sync, or a retry wait that a wake event could also end, so the loop renews now. A renewal
   * backoff or a wait the server asked for is left to run out.
   */
  private renewRefusedToken(refusedToken: string): void {
    if (!this.isActive || this.store.get('accessToken') !== refusedToken) {
      return
    }
    if (this.pollingRetry?.wakeable) {
      this.clearPollingRetry()
    }
    const active = this.activeSync
    if (active && active.accessToken === refusedToken && !active.controller.signal.aborted) {
      active.abortedForRenewal = true
      active.controller.abort(
        new DOMException('Matrix sync ended to renew the token', 'AbortError')
      )
    }
  }

  private registerWakeListeners(): void {
    this.cleanupWakeListeners?.()
    const onWake = (): void => {
      this.handleWakeTrigger()
    }
    const onVisibilityChange = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        this.handleWakeTrigger()
      }
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', onWake)
      window.addEventListener('focus', onWake)
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    this.cleanupWakeListeners = () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', onWake)
        window.removeEventListener('focus', onWake)
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      this.cleanupWakeListeners = undefined
    }
  }

  /**
   * Poll the server to get the latest data and get notified of changes
   *
   * @param interval
   * @param onSyncSuccess
   * @param onSyncError
   */
  private async poll(
    interval: number,
    session: number,
    isStartupSettled: () => boolean,
    renewAuthorization: () => Promise<void>,
    onSyncSuccess: (response: MatrixSyncResponse) => void | Promise<void>,
    onSyncError: (error: unknown, options?: { forceDegraded?: boolean }) => void | Promise<void>
  ): Promise<void> {
    let consecutiveRenewalFailures = 0
    // Stop clears the owned retry and wakes this loop without reporting an error.
    while (this.isActive && session === this.session) {
      let syncingRetries = 0
      let overrideDelayMs: number | undefined
      let wakeable = true
      try {
        const result = await this.syncWithRenewal(session, isStartupSettled, renewAuthorization)
        if (!result) {
          return
        }
        consecutiveRenewalFailures = 0
        await this.handlePollSuccess(session, result, onSyncSuccess)
      } catch (error) {
        if (!this.isActive || session !== this.session) {
          return
        }
        if (error === WAKE_REFRESH_SENTINEL) {
          continue
        }
        const outcome = await this.handlePollFailure(
          session,
          error,
          consecutiveRenewalFailures,
          isStartupSettled,
          onSyncError
        )
        if (outcome.stop) {
          return
        }
        consecutiveRenewalFailures = outcome.consecutiveRenewalFailures
        syncingRetries = outcome.syncingRetries
        overrideDelayMs = outcome.overrideDelayMs
        wakeable = outcome.wakeable
      }
      if (!this.isActive || session !== this.session) {
        return
      }
      await this.waitForNextPoll(interval, syncingRetries, overrideDelayMs, wakeable)
    }
  }

  private async handlePollSuccess(
    session: number,
    result: { response: MatrixSyncResponse; renewed: boolean },
    onSyncSuccess: (response: MatrixSyncResponse) => void | Promise<void>
  ): Promise<void> {
    if (!this.isActive || session !== this.session) {
      return
    }
    await onSyncSuccess(result.response)
    if (result.renewed && this.isActive && session === this.session) {
      await this.healthListener?.({ reason: 'token_renewed' })
    }
  }

  private async handlePollFailure(
    session: number,
    error: unknown,
    consecutiveRenewalFailures: number,
    isStartupSettled: () => boolean,
    onSyncError: (error: unknown, options?: { forceDegraded?: boolean }) => void | Promise<void>
  ): Promise<{
    stop: boolean
    consecutiveRenewalFailures: number
    syncingRetries: number
    overrideDelayMs: number | undefined
    wakeable: boolean
  }> {
    const isRenewalFailure = isRenewalFailedMarker(error)
    const cause = isRenewalFailure ? error.cause : error

    if (isRenewalFailure && getMatrixErrorCode(cause) === 'M_USER_DEACTIVATED') {
      // Read before onSyncError, which settles a pending startup by rejecting it.
      const started = isStartupSettled()
      await onSyncError(cause, { forceDegraded: true })
      if (this.isActive && session === this.session) {
        this.isActive = false
        this.cleanupWakeListeners?.()
        // During startup the rejected start() hands the deactivation to its caller.
        if (started) {
          await this.deactivatedListener?.()
        }
      }

      return {
        stop: true,
        consecutiveRenewalFailures,
        syncingRetries: 0,
        overrideDelayMs: undefined,
        wakeable: true
      }
    }

    await onSyncError(cause, { forceDegraded: isRenewalFailure })
    const syncingRetries = this.store.get('pollingRetries')
    const nextRenewalFailures = isRenewalFailure
      ? consecutiveRenewalFailures + 1
      : consecutiveRenewalFailures
    const overrideDelayMs = computeRetryDelayMs(isRenewalFailure, nextRenewalFailures, cause)
    // Focus, online and visibility events must not cut short a renewal backoff or a server wait.
    const wakeable = !isRenewalFailure && !isRateLimited(cause)
    if (this.isActive && session === this.session) {
      logger.log(`Retry syncing... ${syncingRetries} retries so far`)
    }

    return {
      stop: false,
      consecutiveRenewalFailures: nextRenewalFailures,
      syncingRetries,
      overrideDelayMs,
      wakeable
    }
  }

  private async syncWithRenewal(
    session: number,
    isStartupSettled: () => boolean,
    renewAuthorization: () => Promise<void>
  ): Promise<{ response: MatrixSyncResponse; renewed: boolean } | undefined> {
    try {
      const response = await this.sync(isStartupSettled())

      return { response, renewed: false }
    } catch (error) {
      if (
        getMatrixErrorCode(error) !== 'M_UNKNOWN_TOKEN' ||
        !this.isActive ||
        session !== this.session
      ) {
        throw error
      }
    }
    try {
      await renewAuthorization()
    } catch (renewalError) {
      throw renewalFailure(renewalError)
    }
    if (!this.isActive || session !== this.session) {
      return undefined
    }
    try {
      const response = await this.sync(isStartupSettled())

      return { response, renewed: true }
    } catch (syncError) {
      // A token refused right after a successful login means the renewal did not help.
      if (getMatrixErrorCode(syncError) === 'M_UNKNOWN_TOKEN') {
        throw renewalFailure(syncError)
      }
      // The login worked. Report it, then let the sync error take the ordinary retry path.
      if (this.isActive && session === this.session) {
        await this.healthListener?.({ reason: 'token_renewed' })
      }
      throw syncError
    }
  }

  private async waitForNextPoll(
    interval: number,
    syncingRetries: number,
    overrideDelayMs?: number,
    wakeable = true
  ): Promise<void> {
    const delayMs =
      overrideDelayMs ??
      (syncingRetries >= IMMEDIATE_POLLING_RETRIES ? RETRY_INTERVAL + interval : interval)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pollingRetry?.timer === timer) {
          this.pollingRetry = undefined
        }
        resolve()
      }, delayMs)
      this.pollingRetry = { timer, complete: resolve, wakeable }
    })
  }

  /**
   * Use shorter polls from now on if a proxy ended this /sync because it was held too long.
   *
   * Only a /sync that had been held for 30 seconds counts, because a shorter hold does not help
   * the others. An HTTP error without a Matrix error code comes from a proxy, for example a 504.
   * A dropped connection can also mean that the device slept or changed network, so it takes two
   * of them without a fully held poll in between. A relay outage mistaken for such a proxy costs
   * extra requests, nothing else.
   */
  private async shortenCutLongPoll(error: unknown, heldMs: number): Promise<void> {
    // A failed fetch rejects with a named error. For an HTTP error MatrixHttpClient throws the
    // response body, which has no name.
    const errorName = (error as { name?: unknown } | null | undefined)?.name
    if (
      this.longPollTimeoutMs === SHORT_LONG_POLL_TIMEOUT_MS ||
      heldMs < SHORT_LONG_POLL_TIMEOUT_MS ||
      getMatrixErrorCode(error) !== undefined ||
      // stop() or this client's own timeout, not the proxy.
      errorName === 'AbortError'
    ) {
      return
    }
    if (errorName !== undefined && ++this.droppedLongPolls < 2) {
      return
    }
    this.longPollTimeoutMs = SHORT_LONG_POLL_TIMEOUT_MS
    await this.store.update({ pollingTimeout: SHORT_LONG_POLL_TIMEOUT_MS })
  }

  /**
   * Get state from server
   */
  private async sync(canAbortOnWake = false): Promise<MatrixSyncResponse> {
    return this.requiresAuthorization('sync', async (accessToken) => {
      const syncAttempt: ActiveSyncAttempt = {
        controller: new AbortController(),
        accessToken,
        startedAt: Date.now(),
        canAbortOnWake,
        abortedByWake: false,
        abortedForRenewal: false
      }
      this.activeSync = syncAttempt
      const filter = this.syncFilter
      const filterId = filter?.userId === this.store.get('userId') ? filter?.id : undefined
      try {
        const response = await this.eventService.sync(accessToken, {
          pollingTimeout: this.store.get('pollingTimeout'),
          syncToken: this.store.get('syncToken'),
          filter: filterId,
          signal: syncAttempt.controller.signal
        })
        if (Date.now() - syncAttempt.startedAt >= LONG_POLL_TIMEOUT_MS) {
          this.droppedLongPolls = 0
        }

        return response
      } catch (error) {
        if (syncAttempt.abortedByWake) {
          throw WAKE_REFRESH_SENTINEL
        }
        if (syncAttempt.abortedForRenewal) {
          // Take the same renewal path as a /sync the server refused.
          throw Object.assign(new Error('Access token refused on another request'), {
            errcode: 'M_UNKNOWN_TOKEN'
          })
        }
        const errcode = getMatrixErrorCode(error)
        if (
          filterId !== undefined &&
          this.syncFilter === filter &&
          (errcode === 'M_NOT_FOUND' || errcode === 'M_INVALID_PARAM')
        ) {
          // The server no longer knows the filter: sync unfiltered rather than fail every poll.
          this.syncFilter = undefined
        }
        await this.shortenCutLongPoll(error, Date.now() - syncAttempt.startedAt)
        throw error
      } finally {
        if (this.activeSync === syncAttempt) {
          this.activeSync = undefined
        }
      }
    })
  }

  /**
   * A helper method that makes sure an access token is provided
   *
   * @param name
   * @param action
   */
  private async requiresAuthorization<T>(
    name: string,
    action: (accessToken: string) => Promise<T>
  ): Promise<T> {
    if (!this.isActive) {
      throw new DOMException('Matrix client stopped', 'AbortError')
    }

    const storedToken: string | undefined = this.store.get('accessToken')

    if (!storedToken) {
      return Promise.reject(`${name} requires authorization but no access token has been provided.`)
    }

    try {
      return await action(storedToken)
    } catch (error) {
      if (name !== 'sync' && getMatrixErrorCode(error) === 'M_UNKNOWN_TOKEN') {
        this.renewRefusedToken(storedToken)
      }
      throw error
    }
  }

  /**
   * Create a transaction ID
   */
  private async createTxnId(): Promise<string> {
    const previousTxnIdLock = this.txnIdLock
    let unlockTxnId!: () => void
    this.txnIdLock = new Promise<void>((resolve) => {
      unlockTxnId = resolve
    })

    await previousTxnIdLock

    try {
      const timestamp = new Date().getTime()
      const counter = this.store.get('txnNo')

      await this.store.update({
        txnNo: counter + 1
      })

      return `m${timestamp}.${counter}`
    } finally {
      unlockTxnId()
    }
  }
}
