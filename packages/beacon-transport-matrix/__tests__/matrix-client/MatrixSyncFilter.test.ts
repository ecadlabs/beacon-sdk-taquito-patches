import { LocalStorage } from '@ecadlabs/beacon-core'
import { MatrixClient } from '../../src/matrix-client/MatrixClient'
import { MatrixRoom } from '../../src/matrix-client/models/MatrixRoom'

const USER_ID = '@matrix-user:relay.example'
const user = { id: 'matrix-user', password: 'matrix-password', deviceId: 'matrix-device' }

interface Call {
  method: string
  url: URL
  body: unknown
}

/**
 * A relay that answers login, filter uploads and /sync. `onFilter` and `onSync` decide the
 * responses; syncs answer after a short delay so the poll loop does not spin.
 */
const installRelay = (handlers: {
  onFilter?: (body: unknown) => Response | Promise<Response>
  onSync?: (url: URL, index: number) => Response
}) => {
  const calls: Call[] = []
  let syncs = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method: init?.method ?? 'GET', url, body })
    if (url.pathname.endsWith('/login')) {
      return Response.json({ user_id: USER_ID, device_id: 'matrix-device', access_token: 'token' })
    }
    if (url.pathname.endsWith('/filter')) {
      return handlers.onFilter?.(body) ?? Response.json({ filter_id: '7' })
    }
    await new Promise((resolve) => setTimeout(resolve, 5))

    return handlers.onSync?.(url, syncs++) ?? Response.json({ next_batch: `s${syncs}` })
  })

  return {
    calls,
    syncs: () => calls.filter((call) => call.url.pathname.endsWith('/sync'))
  }
}

describe('Matrix sync filter', () => {
  let client: MatrixClient | undefined

  beforeEach(() => localStorage.clear())

  afterEach(async () => {
    await client?.stop()
    client = undefined
    vi.restoreAllMocks()
    localStorage.clear()
  })

  const start = async () => {
    client = MatrixClient.create({ baseUrl: 'https://relay.example', storage: new LocalStorage() })
    await client.start(user)

    return client
  }

  it('uploads a filter for the logged-in user and sends its ID with later syncs', async () => {
    const relay = installRelay({})
    await start()

    await vi.waitFor(() =>
      expect(relay.syncs().some((call) => call.url.searchParams.get('filter') === '7')).toBe(true)
    )
    const upload = relay.calls.find((call) => call.url.pathname.endsWith('/filter'))
    expect(upload?.method).toBe('POST')
    expect(upload?.url.pathname.endsWith(`/user/${encodeURIComponent(USER_ID)}/filter`)).toBe(true)
    expect(upload?.body).toMatchObject({
      account_data: { not_types: ['*'] },
      presence: { not_types: ['*'] },
      room: {
        ephemeral: { not_types: ['*'] },
        state: { types: ['m.room.create', 'm.room.member'] },
        timeline: { not_senders: [USER_ID] }
      }
    })
    // Only syncs that start after the upload resolves carry the filter.
    expect(relay.calls.filter((call) => call.url.pathname.endsWith('/filter'))).toHaveLength(1)
  })

  it('keeps syncing without a filter when the upload is rejected', async () => {
    const relay = installRelay({
      onFilter: () => Response.json({ errcode: 'M_BAD_JSON', error: 'Bad filter' }, { status: 400 })
    })
    await start()

    await vi.waitFor(() => expect(relay.syncs().length).toBeGreaterThan(3))
    expect(relay.syncs().every((call) => !call.url.searchParams.has('filter'))).toBe(true)
  })

  it('drops a filter the server no longer knows and syncs unfiltered', async () => {
    let rejected = false
    const relay = installRelay({
      onSync: (url, index) => {
        if (url.searchParams.get('filter') === '7' && !rejected) {
          rejected = true

          return Response.json({ errcode: 'M_NOT_FOUND', error: 'No such filter' }, { status: 404 })
        }

        return Response.json({ next_batch: `s${index}` })
      }
    })
    await start()

    await vi.waitFor(() => expect(rejected).toBe(true))
    const rejectedAt = relay
      .syncs()
      .findIndex((call) => call.url.searchParams.get('filter') === '7')
    await vi.waitFor(() => expect(relay.syncs().length).toBeGreaterThan(rejectedAt + 2))
    expect(
      relay
        .syncs()
        .slice(rejectedAt + 1)
        .every((call) => !call.url.searchParams.has('filter'))
    ).toBe(true)
  })

  it('uploads a new filter after a restart while the old upload is still in flight', async () => {
    // The relay holds every upload until the test answers it, also after the client stops.
    const uploads: Array<(id: string) => void> = []
    let expireToken = false
    const relay = installRelay({
      onFilter: () =>
        new Promise((resolve) => {
          uploads.push((id) => resolve(Response.json({ filter_id: id })))
        }),
      onSync: (_url, index) => {
        if (expireToken) {
          expireToken = false

          return Response.json({ errcode: 'M_UNKNOWN_TOKEN', error: 'Expired' }, { status: 401 })
        }

        return Response.json({ next_batch: `s${index}` })
      }
    })
    const restarted = await start()
    await vi.waitFor(() => expect(uploads).toHaveLength(1))

    await restarted.stop()
    const restartedAt = relay.syncs().length
    await restarted.start(user)
    await vi.waitFor(() => expect(uploads).toHaveLength(2))

    // The stopped session's upload answers while the new one is still open.
    uploads[0]?.('7')
    const logins = () => relay.calls.filter((call) => call.url.pathname.endsWith('/login'))
    expireToken = true
    await vi.waitFor(() => expect(logins()).toHaveLength(3))
    // The login after the expired token finds the new session's upload still open.
    expect(uploads).toHaveLength(2)

    uploads[1]?.('8')
    await vi.waitFor(() =>
      expect(relay.syncs().some((call) => call.url.searchParams.get('filter') === '8')).toBe(true)
    )
    expect(
      relay
        .syncs()
        .slice(restartedAt)
        .every((call) => call.url.searchParams.get('filter') !== '7')
    ).toBe(true)
  })

  it('still learns both members when its own events arrive only as room state', () => {
    // With own senders filtered from the timeline, a newly joined room carries the user's own
    // create and join events in `state` and only the peer's join in the timeline.
    const [room] = MatrixRoom.fromSync({
      join: {
        '!room:relay.example': {
          state: {
            events: [
              {
                type: 'm.room.create',
                sender: USER_ID,
                state_key: '',
                content: {},
                origin_server_ts: 1
              },
              {
                type: 'm.room.member',
                sender: USER_ID,
                state_key: USER_ID,
                content: { membership: 'join' },
                origin_server_ts: 2
              }
            ]
          },
          timeline: {
            events: [
              {
                type: 'm.room.member',
                sender: '@peer:relay.example',
                state_key: '@peer:relay.example',
                content: { membership: 'join' },
                origin_server_ts: 3
              }
            ]
          }
        }
      }
    })

    expect(room?.members).toEqual([USER_ID, '@peer:relay.example'])
  })
})
