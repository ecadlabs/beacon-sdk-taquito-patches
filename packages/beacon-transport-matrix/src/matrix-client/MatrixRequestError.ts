/**
 * A Matrix homeserver answered a request with a non-success status.
 *
 * `errcode` repeats the Matrix error code from the response body, for example
 * `M_LIMIT_EXCEEDED`, `M_USER_LOCKED` or `M_USER_SUSPENDED`. `retryAfterMs` is set
 * when the server advised a delay, from `retry_after_ms` or the `Retry-After` header.
 */
export class MatrixRequestError extends Error {
  public readonly errcode?: string

  constructor(
    public readonly status: number,
    public readonly body: unknown,
    public readonly retryAfterMs?: number
  ) {
    const fields =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
    const errcode = typeof fields.errcode === 'string' ? fields.errcode : undefined
    const detail = typeof fields.error === 'string' ? `: ${fields.error}` : ''
    super(`Matrix request failed with status ${status}${errcode ? ` (${errcode})` : ''}${detail}`)
    this.name = 'MatrixRequestError'
    Object.setPrototypeOf(this, new.target.prototype)
    if (errcode !== undefined) {
      this.errcode = errcode
    }
  }
}
