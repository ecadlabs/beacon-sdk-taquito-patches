export interface MatrixEventFilter {
  types?: string[]
  not_types?: string[]
  senders?: string[]
  not_senders?: string[]
  limit?: number
}

/** A Matrix /sync filter, as uploaded to /user/{userId}/filter. */
export interface MatrixSyncFilter {
  event_fields?: string[]
  account_data?: MatrixEventFilter
  presence?: MatrixEventFilter
  room?: {
    account_data?: MatrixEventFilter
    ephemeral?: MatrixEventFilter
    state?: MatrixEventFilter
    timeline?: MatrixEventFilter
  }
}

export interface MatrixFilterCreateResponse {
  type?: 'filter_create'
  filter_id: string
}
