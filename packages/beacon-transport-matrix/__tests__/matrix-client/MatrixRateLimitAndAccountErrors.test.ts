import { LocalStorage } from '@ecadlabs/beacon-core'
import { MatrixClient, MatrixHealthTransition } from '../../src/matrix-client/MatrixClient'
import { MatrixHttpClient } from '../../src/matrix-client/MatrixHttpClient'
import { MatrixRequestError } from '../../src/matrix-client/MatrixRequestError'
import { MatrixMessageType } from '../../src/matrix-client/models/MatrixMessage'
import type { MatrixEventSendResponse } from '../../src/matrix-client/models/api/MatrixEventSend'
import type { MatrixRoomJoinResponse } from '../../src/matrix-client/models/api/MatrixRoomJoin'

const rateLimited = (body: object = { errcode: 'M_LIMIT_EXCEEDED' }, headers?: HeadersInit) =>
  Response.json(body, { status: 429, headers })

describe('Matrix rate limits and account errors (#261)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllTimers()
    vi.useRealTimers()
    localStorage.clear()
  })

  describe('MatrixHttpClient', () => {
    it('resends a rate-limited request unchanged after the advised delay', async () => {
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(rateLimited({ errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 2000 }))
        .mockResolvedValueOnce(Response.json({ event_id: '$sent' }))
      const client = new MatrixHttpClient('https://matrix.example')

      const request = client.put<MatrixEventSendResponse>(
        '/rooms/!room/send/m.room.message/txn-1',
        {
          msgtype: MatrixMessageType.TEXT,
          body: 'hi'
        }
      )
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchMock).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(1999)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)

      await expect(request).resolves.toEqual({ event_id: '$sent' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const [first, second] = fetchMock.mock.calls
      expect(second?.[0]).toBe(first?.[0])
      expect(second?.[1]?.body).toBe(first?.[1]?.body)
      expect(String(second?.[0])).toMatch(/\/send\/m\.room\.message\/txn-1$/)
    })

    it('reads the delay from the Retry-After header when the body has none', async () => {
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(rateLimited(undefined, { 'Retry-After': '3' }))
        .mockResolvedValueOnce(Response.json({ room_id: '!new' }))
      const client = new MatrixHttpClient('https://matrix.example')

      const request = client.post<MatrixRoomJoinResponse>('/rooms/!room/join', {})
      await vi.advanceTimersByTimeAsync(2999)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)

      await expect(request).resolves.toEqual({ room_id: '!new' })
    })

    it('fails at once with a typed error when the advised delay is above the cap', async () => {
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(rateLimited({ errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 300_000 }))
      const client = new MatrixHttpClient('https://matrix.example')

      const error = await client
        .post<MatrixRoomJoinResponse>('/rooms/!room/join', {})
        .catch((reason: unknown) => reason)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(error).toBeInstanceOf(MatrixRequestError)
      expect(error).toMatchObject({
        status: 429,
        errcode: 'M_LIMIT_EXCEEDED',
        retryAfterMs: 300_000
      })
    })

    it('ignores delays that cannot be represented in milliseconds', async () => {
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          rateLimited({ retry_after_ms: 1e100 }, { 'Retry-After': '9'.repeat(320) })
        )
        .mockResolvedValueOnce(Response.json({ room_id: '!new' }))
      const client = new MatrixHttpClient('https://matrix.example')

      const outcome = client
        .post<MatrixRoomJoinResponse>('/rooms/!room/join', {})
        .catch((reason: unknown) => reason)
      await vi.advanceTimersByTimeAsync(1000)
      await expect(outcome).resolves.toEqual({ room_id: '!new' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('gives up after a bounded number of rate-limited attempts', async () => {
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => rateLimited())
      const client = new MatrixHttpClient('https://matrix.example')

      const outcome = client
        .post<MatrixRoomJoinResponse>('/rooms/!room/join', {})
        .catch((reason: unknown) => reason)
      await vi.advanceTimersByTimeAsync(30_000)

      await expect(outcome).resolves.toMatchObject({ status: 429, errcode: 'M_LIMIT_EXCEEDED' })
      expect(fetchMock).toHaveBeenCalledTimes(4)
    })

    it('reports the rate limit instead of a timeout when the next wait would outlast the request', async () => {
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async () =>
          rateLimited({ errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 10_000 })
        )
      const client = new MatrixHttpClient('https://matrix.example')

      const outcome = client
        .post<MatrixRoomJoinResponse>('/rooms/!room/join', {})
        .catch((reason: unknown) => reason)
      await vi.advanceTimersByTimeAsync(30_000)

      await expect(outcome).resolves.toMatchObject({ status: 429, retryAfterMs: 10_000 })
      expect(fetchMock).toHaveBeenCalledTimes(3)
    })

    it('stops waiting when the client cancels its requests', async () => {
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(rateLimited({ errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 5000 }))
      const client = new MatrixHttpClient('https://matrix.example')

      const outcome = client
        .post<MatrixRoomJoinResponse>('/rooms/!room/join', {})
        .catch((reason: unknown) => reason)
      await vi.advanceTimersByTimeAsync(0)
      await client.cancelAllRequests()

      await expect(outcome).resolves.toMatchObject({ name: 'AbortError' })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('keeps the status and Matrix fields of other failures', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json({ errcode: 'M_USER_SUSPENDED', error: 'suspended' }, { status: 403 })
      )
      const client = new MatrixHttpClient('https://matrix.example')

      const error = await client
        .post<MatrixRoomJoinResponse>('/rooms/!room/join', {})
        .catch((reason: unknown) => reason)

      expect(error).toBeInstanceOf(MatrixRequestError)
      expect(error).toMatchObject({
        status: 403,
        errcode: 'M_USER_SUSPENDED',
        body: { errcode: 'M_USER_SUSPENDED', error: 'suspended' }
      })
    })
  })

  describe('MatrixClient', () => {
    type Reply = () => Response | Promise<Response>

    const syncOk =
      (batch: string): Reply =>
      () =>
        Response.json({ next_batch: batch, rooms: {} })

    const createRelay = (syncReplies: Reply[], sendReplies: Reply[] = []) => {
      const calls: string[] = []
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input)
        if (url.endsWith('/login')) {
          calls.push('login')
          return Response.json({ user_id: '@u:relay', device_id: 'd', access_token: 'token' })
        }
        if (url.includes('/sync')) {
          calls.push('sync')
          const reply = syncReplies.shift()
          if (reply) {
            return reply()
          }
          // Later long polls stay open until the client aborts them.
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true
            })
          })
        }
        if (url.includes('/send/')) {
          calls.push('send')
          return (sendReplies.shift() ?? (() => Response.json({ event_id: '$sent' })))()
        }
        throw new Error(`Unexpected URL: ${url}`)
      })
      const client = MatrixClient.create({
        baseUrl: 'https://relay.example',
        storage: new LocalStorage(`matrix-261-${Math.random()}`)
      })
      const health: MatrixHealthTransition[] = []
      client.onHealthTransition((event) => {
        health.push(event)
      })
      const count = (name: string): number => calls.filter((call) => call === name).length

      return { client, health, count }
    }

    const user = { id: 'user', password: 'password', deviceId: 'device' }
    const locked = (): Response =>
      Response.json({ errcode: 'M_USER_LOCKED', soft_logout: true }, { status: 401 })

    it('keeps the session while the account is locked and polls with a slow backoff', async () => {
      const serverError = (): Response => Response.json({}, { status: 502 })
      const { client, health, count } = createRelay([
        syncOk('s1'),
        serverError,
        locked,
        locked,
        syncOk('s2')
      ])
      try {
        await client.start(user)
        await vi.advanceTimersByTimeAsync(0)
        // The retry after the 502 has no delay; the next tick sends the locked sync.
        await vi.advanceTimersByTimeAsync(1)
        expect(count('sync')).toBe(3)
        expect(health).toEqual([{ health: 'degraded', reason: 'account_locked' }])

        // An earlier failure of another kind does not lengthen the first wait,
        // and regaining focus does not cut it short.
        window.dispatchEvent(new Event('focus'))
        await vi.advanceTimersByTimeAsync(29_999)
        expect(count('sync')).toBe(3)
        await vi.advanceTimersByTimeAsync(1)
        expect(count('sync')).toBe(4)

        await vi.advanceTimersByTimeAsync(59_999)
        expect(count('sync')).toBe(4)
        await vi.advanceTimersByTimeAsync(1)

        expect(count('sync')).toBe(5)
        expect(count('login')).toBe(1)
        expect(health).toEqual([{ health: 'degraded', reason: 'account_locked' }, { health: 'ok' }])
      } finally {
        await client.stop()
      }
    })

    it('respects a short rate limit on wake and refreshes the next long poll', async () => {
      const { client, count } = createRelay([
        syncOk('s1'),
        () => rateLimited({ errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 5000 })
      ])
      try {
        await client.start(user)
        await vi.advanceTimersByTimeAsync(1100)
        window.dispatchEvent(new Event('focus'))
        await vi.advanceTimersByTimeAsync(3899)
        expect(count('sync')).toBe(2)
        await vi.advanceTimersByTimeAsync(1)
        expect(count('sync')).toBe(3)

        await vi.advanceTimersByTimeAsync(1000)
        window.dispatchEvent(new Event('online'))
        await vi.advanceTimersByTimeAsync(0)
        expect(count('sync')).toBe(4)
      } finally {
        await client.stop()
      }
    })

    it.each([
      { hint: 60_000, wait: 60_000 },
      { hint: 2_147_483_648, wait: 3_600_000 }
    ])('waits $wait ms when a sync stays rate limited for $hint ms', async ({ hint, wait }) => {
      const { client, health, count } = createRelay([
        syncOk('s1'),
        () => rateLimited({ errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: hint }),
        syncOk('s2')
      ])
      try {
        await client.start(user)
        await vi.advanceTimersByTimeAsync(0)
        expect(health).toEqual([{ health: 'degraded', reason: 'rate_limited' }])

        await vi.advanceTimersByTimeAsync(1)
        expect(count('sync')).toBe(2)
        await vi.advanceTimersByTimeAsync(wait - 2)
        expect(count('sync')).toBe(2)
        await vi.advanceTimersByTimeAsync(1)

        expect(count('sync')).toBe(3)
        expect(health).toEqual([{ health: 'degraded', reason: 'rate_limited' }, { health: 'ok' }])
      } finally {
        await client.stop()
      }
    })

    it('ignores late suspensions and recoveries from the previous session', async () => {
      const lateFailure = Promise.withResolvers<Response>()
      const lateSuccess = Promise.withResolvers<Response>()
      const suspended = () => Response.json({ errcode: 'M_USER_SUSPENDED' }, { status: 403 })
      const syncReplies = [syncOk('s1')]
      const { client, health, count } = createRelay(syncReplies, [
        () => lateFailure.promise,
        () => lateSuccess.promise,
        suspended
      ])
      try {
        await client.start(user)
        const failed = client
          .sendTextMessage('!room:relay', 'first')
          .catch((reason: unknown) => reason)
        const sent = client.sendTextMessage('!room:relay', 'second')
        await vi.advanceTimersByTimeAsync(0)
        expect(count('send')).toBe(2)
        await client.stop()

        syncReplies.push(syncOk('s2'))
        await client.start(user)
        lateFailure.resolve(suspended())
        await expect(failed).resolves.toMatchObject({ errcode: 'M_USER_SUSPENDED' })
        expect(health).toEqual([])

        await expect(client.sendTextMessage('!room:relay', 'third')).rejects.toMatchObject({
          errcode: 'M_USER_SUSPENDED'
        })
        lateSuccess.resolve(Response.json({ event_id: '$sent' }))
        await sent
        expect(health).toEqual([{ health: 'degraded', reason: 'account_suspended' }])
      } finally {
        await client.stop()
      }
    })

    it('reports a suspended account until a later request succeeds', async () => {
      let resolveSync!: (response: Response) => void
      const pendingSync = new Promise<Response>((resolve) => {
        resolveSync = resolve
      })
      const { client, health } = createRelay(
        [syncOk('s1'), () => pendingSync, syncOk('s3')],
        [() => Response.json({ errcode: 'M_USER_SUSPENDED' }, { status: 403 })]
      )
      const suspended = { health: 'degraded', reason: 'account_suspended' }
      const rateLimitedHealth = { health: 'degraded', reason: 'rate_limited' }
      try {
        await client.start(user)
        await vi.advanceTimersByTimeAsync(0)

        const error = await client
          .sendTextMessage('!room:relay', 'hello')
          .catch((reason: unknown) => reason)
        expect(error).toBeInstanceOf(MatrixRequestError)
        expect(error).toMatchObject({ status: 403, errcode: 'M_USER_SUSPENDED' })
        expect(health).toEqual([suspended])

        // A sync problem takes precedence; once sync recovers, the suspension still shows.
        resolveSync(rateLimited({ errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 60_000 }))
        await vi.advanceTimersByTimeAsync(0)
        expect(health).toEqual([suspended, rateLimitedHealth])
        await vi.advanceTimersByTimeAsync(60_000)
        expect(health).toEqual([suspended, rateLimitedHealth, suspended])

        await client.sendTextMessage('!room:relay', 'hello again')
        expect(health).toEqual([suspended, rateLimitedHealth, suspended, { health: 'ok' }])
      } finally {
        await client.stop()
      }
    })
  })
})
