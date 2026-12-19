import { LocalStorage } from '@ecadlabs/beacon-core'
import { MatrixClient } from '../../src/matrix-client/MatrixClient'

describe('Matrix long poll', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  // Below the 60 seconds after which some NATs forget an idle TCP connection.
  it('asks the relay to hold an idle /sync for 55 seconds', async () => {
    const syncs: URL[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/login')) {
        return Response.json({ user_id: '@user:relay.example', access_token: 'token' })
      }
      if (!url.pathname.endsWith('/sync')) {
        return Response.json({})
      }
      syncs.push(url)
      if (syncs.length === 1) {
        return Response.json({ next_batch: 's1' })
      }

      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      )
    })
    const client = MatrixClient.create({
      baseUrl: 'https://relay.example',
      storage: new LocalStorage()
    })

    await client.start({ id: 'user', password: 'password', deviceId: 'device' })
    await vi.waitFor(() => expect(syncs).toHaveLength(2))
    await client.stop()

    expect(syncs[0]?.searchParams.has('timeout')).toBe(false)
    expect(syncs[1]?.searchParams.get('timeout')).toBe('55000')
  })

  describe('access token refused on a send while a /sync is held', () => {
    const room = '!room:relay.example'

    // A relay that holds /sync for its `timeout` and refuses tokens that are not in `valid`.
    const fakeRelay = (login: (attempt: number) => Response) => {
      const relay = { logins: 0, valid: new Set<string>() }
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/login')) {
          return login(++relay.logins)
        }
        const token = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '')
        if (!token || !relay.valid.has(token)) {
          return Response.json({ errcode: 'M_UNKNOWN_TOKEN', error: 'Invalid' }, { status: 401 })
        }
        if (!url.pathname.endsWith('/sync')) {
          return Response.json({ event_id: '$event' })
        }
        const timeout = Number(url.searchParams.get('timeout') ?? 0)
        if (!timeout) {
          return Response.json({ next_batch: 'batch' })
        }

        return new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(Response.json({ next_batch: 'batch' })), timeout)
          init?.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              reject(init.signal?.reason)
            },
            { once: true }
          )
        })
      })

      return relay
    }

    const loggedIn = (relay: { valid: Set<string> }, token: string): Response => {
      relay.valid.add(token)

      return Response.json({ user_id: '@user:relay.example', access_token: token })
    }

    const startIdleClient = async (): Promise<MatrixClient> => {
      const client = MatrixClient.create({
        baseUrl: 'https://relay.example',
        storage: new LocalStorage()
      })
      await client.start({ id: 'user', password: 'password', deviceId: 'device' })
      // The second /sync is now held by the relay for 55 seconds.
      await vi.advanceTimersByTimeAsync(1_000)

      return client
    }

    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('renews the token at once instead of after the held /sync ends', async () => {
      const relay = fakeRelay((attempt) => loggedIn(relay, `token-${attempt}`))
      const client = await startIdleClient()
      relay.valid.clear()

      await expect(client.sendTextMessage(room, 'a')).rejects.toMatchObject({
        errcode: 'M_UNKNOWN_TOKEN'
      })
      await vi.advanceTimersByTimeAsync(1)

      expect(relay.logins).toBe(2)
      await expect(client.sendTextMessage(room, 'b')).resolves.toBeUndefined()
      await client.stop()
    })

    it('waits out the Retry-After of a rate-limited renewal', async () => {
      const relay = fakeRelay((attempt) =>
        attempt === 2
          ? Response.json(
              { errcode: 'M_LIMIT_EXCEEDED', error: 'Too many', retry_after_ms: 60_000 },
              { status: 429 }
            )
          : loggedIn(relay, `token-${attempt}`)
      )
      const client = await startIdleClient()
      relay.valid.clear()

      await expect(client.sendTextMessage(room, 'a')).rejects.toMatchObject({
        errcode: 'M_UNKNOWN_TOKEN'
      })
      await vi.advanceTimersByTimeAsync(1)
      expect(relay.logins).toBe(2)

      // Another refused send during the server's wait must not log in again early.
      await vi.advanceTimersByTimeAsync(30_000)
      await expect(client.sendTextMessage(room, 'b')).rejects.toMatchObject({
        errcode: 'M_UNKNOWN_TOKEN'
      })
      await vi.advanceTimersByTimeAsync(29_998)
      expect(relay.logins).toBe(2)

      await vi.advanceTimersByTimeAsync(10)
      expect(relay.logins).toBe(3)
      await expect(client.sendTextMessage(room, 'c')).resolves.toBeUndefined()
      await client.stop()
    })
  })
})
