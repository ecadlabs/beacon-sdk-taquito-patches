/** @vitest-environment node */

import type { MockInstance } from 'vitest'
import { MatrixHttpClient } from '../../src/matrix-client/MatrixHttpClient'
import { MatrixRoom } from '../../src/matrix-client/models/MatrixRoom'
import { MatrixMessageType } from '../../src/matrix-client/models/MatrixMessage'
import { MatrixEventService } from '../../src/matrix-client/services/MatrixEventService'
import { MatrixRoomService } from '../../src/matrix-client/services/MatrixRoomService'
import { MatrixUserService } from '../../src/matrix-client/services/MatrixUserService'

const createServices = () => {
  const http = new MatrixHttpClient('https://matrix.example')
  return {
    users: new MatrixUserService(http),
    rooms: new MatrixRoomService(http),
    events: new MatrixEventService(http)
  }
}

interface EndpointCase {
  name: string
  method: 'GET' | 'POST' | 'PUT'
  call: (services: ReturnType<typeof createServices>) => Promise<unknown>
  url: string
}

describe('Matrix client-server API version', () => {
  let fetchMock: MockInstance<(...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>>

  beforeEach(() => {
    fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}))
  })

  afterEach(() => vi.restoreAllMocks())

  it.each<EndpointCase>([
    {
      name: 'login',
      method: 'POST',
      call: ({ users }) => users.login('@user:matrix.example', 'secret', 'device'),
      url: 'https://matrix.example/_matrix/client/v3/login'
    },
    {
      name: 'sync',
      method: 'GET',
      call: ({ events }) => events.sync('token', { syncToken: 'since', pollingTimeout: 30000 }),
      url: 'https://matrix.example/_matrix/client/v3/sync?timeout=30000&since=since'
    },
    {
      name: 'createRoom',
      method: 'POST',
      call: ({ rooms }) => rooms.createRoom('token', { invite: ['@peer:matrix.example'] }),
      url: 'https://matrix.example/_matrix/client/v3/createRoom'
    },
    {
      name: 'invite',
      method: 'POST',
      call: ({ rooms }) =>
        rooms.inviteToRoom('token', '@peer:matrix.example', MatrixRoom.from('!r:m')),
      url: 'https://matrix.example/_matrix/client/v3/rooms/!r%3Am/invite'
    },
    {
      name: 'join',
      method: 'POST',
      call: ({ rooms }) => rooms.joinRoom('token', MatrixRoom.from('!r:m')),
      url: 'https://matrix.example/_matrix/client/v3/rooms/!r%3Am/join'
    },
    {
      name: 'joined_rooms',
      method: 'GET',
      call: ({ rooms }) => rooms.getJoinedRooms('token'),
      url: 'https://matrix.example/_matrix/client/v3/joined_rooms'
    },
    {
      name: 'send',
      method: 'PUT',
      call: ({ events }) =>
        events.sendMessage('token', '!r:m', { msgtype: MatrixMessageType.TEXT, body: 'hi' }, 't1'),
      url: 'https://matrix.example/_matrix/client/v3/rooms/!r%3Am/send/m.room.message/t1'
    }
  ])('sends $name to the v3 endpoint', async ({ method, call, url }) => {
    await call(createServices())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(url)
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe(method)
  })

  it('sends the password login body unchanged under the v3 prefix', async () => {
    await createServices().users.login('@user:matrix.example', 'secret', 'device')

    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: '@user:matrix.example' },
        password: 'secret',
        device_id: 'device'
      })
    )
  })
})
