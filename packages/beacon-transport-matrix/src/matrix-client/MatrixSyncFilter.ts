import { MatrixSyncFilter } from './models/api/MatrixFilter'

const NOTHING = { not_types: ['*'] }

/**
 * The parts of /sync that Beacon reads: room membership (create and member events) and text
 * messages from other users, with the event fields that MatrixRoom and MatrixMessage use.
 *
 * Own messages are left out of the timeline. The SDK discards them, and without them a send
 * no longer wakes the sender's long poll. Own create and join events still arrive through the
 * room state of a newly joined room, so membership is unchanged.
 */
export const createSyncFilter = (userId: string): MatrixSyncFilter => ({
  account_data: NOTHING,
  presence: NOTHING,
  room: {
    account_data: NOTHING,
    ephemeral: NOTHING,
    state: { types: ['m.room.create', 'm.room.member'] },
    timeline: {
      types: ['m.room.create', 'm.room.member', 'm.room.message'],
      not_senders: [userId]
    }
  },
  event_fields: ['type', 'content', 'sender', 'state_key', 'event_id', 'origin_server_ts']
})
