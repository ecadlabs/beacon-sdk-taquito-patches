import { Logger } from '@ecadlabs/beacon-core'
import { MatrixRequest, MatrixRequestParams } from './models/api/MatrixRequest'
import { MatrixRequestError } from './MatrixRequestError'

const logger = new Logger('MatrixHttpClient')

export const DEFAULT_HTTP_TIMEOUT_MS = 30_000

// A rate-limited request is resent unchanged, so a message keeps its transaction ID.
const MAX_RATE_LIMIT_RETRIES = 3
const MAX_RATE_LIMIT_WAIT_MS = 10_000
const RATE_LIMIT_BACKOFF_MS = 1_000

/**
 * The server's advised delay: `retry_after_ms` from the body, then the `Retry-After` header.
 * Browsers can read the header only if the relay exposes it through CORS.
 */
const readRetryAfterMs = (response: Response, body: unknown): number | undefined => {
  const bodyDelay = (body as { retry_after_ms?: unknown } | undefined)?.retry_after_ms
  if (typeof bodyDelay === 'number' && Number.isSafeInteger(bodyDelay) && bodyDelay >= 0) {
    return bodyDelay
  }
  const header = response.headers.get('Retry-After')?.trim()
  if (!header) {
    return undefined
  }
  if (/^\d+$/.test(header)) {
    const delay = Number(header) * 1000

    return Number.isSafeInteger(delay) ? delay : undefined
  }
  const date = Date.parse(header)

  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now())
}

/**
 * How long to wait before resending, or undefined when the request should fail now.
 */
const rateLimitDelay = (error: MatrixRequestError, attempt: number): number | undefined => {
  if (error.status !== 429 || attempt >= MAX_RATE_LIMIT_RETRIES) {
    return undefined
  }
  // Without advice, back off exponentially with jitter.
  const delay =
    error.retryAfterMs ?? RATE_LIMIT_BACKOFF_MS * 2 ** attempt * (0.5 + Math.random() / 2)

  return delay <= MAX_RATE_LIMIT_WAIT_MS ? delay : undefined
}

export interface HttpOptions {
  accessToken?: string
  timeoutMs?: number
  signal?: AbortSignal
  onRetryWaitChange?: (waiting: boolean) => void
}

const waitForRetry = (
  delayMs: number,
  signal: AbortSignal,
  onRetryWaitChange: HttpOptions['onRetryWaitChange']
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)

      return
    }
    onRetryWaitChange?.(true)
    const timer = setTimeout(resolve, delayMs)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true }
    )
  }).finally(() => onRetryWaitChange?.(false))

type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE'

const CLIENT_API_V3 = '/_matrix/client/v3'

/**
 * Handling the HTTP connection to the matrix synapse node
 */
export class MatrixHttpClient {
  private abortController: AbortController

  constructor(private readonly baseUrl: string) {
    this.abortController = new AbortController()
  }

  /**
   * Get data from the synapse node
   */
  public async get<T>(
    endpoint: string,
    params?: MatrixRequestParams<T>,
    options?: HttpOptions
  ): Promise<T> {
    return this.send('GET', endpoint, options, params)
  }

  /**
   * Post data to the synapse node
   */
  public async post<T>(
    endpoint: string,
    body: MatrixRequest<T>,
    options?: HttpOptions,
    params?: MatrixRequestParams<T>
  ): Promise<T> {
    return this.send('POST', endpoint, options, params, body)
  }

  /**
   * Put data to the synapse node
   */
  public async put<T>(
    endpoint: string,
    body: MatrixRequest<T>,
    options?: HttpOptions,
    params?: MatrixRequestParams<T>
  ): Promise<T> {
    return this.send('PUT', endpoint, options, params, body)
  }

  public async cancelAllRequests(): Promise<void> {
    this.abortController.abort()
    this.abortController = new AbortController()
  }

  /**
   * Send a request to the synapse node
   */
  private async send<T>(
    method: HttpMethod,
    endpoint: string,
    config?: HttpOptions,
    requestParams?: MatrixRequestParams<T>,
    data?: MatrixRequest<T>
  ): Promise<T> {
    const headers: Record<string, string> = {}
    if (data !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    if (config?.accessToken) {
      headers.Authorization = `Bearer ${config.accessToken}`
    }

    const url = this.buildUrl(this.apiUrl(CLIENT_API_V3), endpoint, requestParams)
    const clientAbortSignal = this.abortController.signal
    const requestAbortController = new AbortController()
    const signal = AbortSignal.any(
      config?.signal
        ? [clientAbortSignal, requestAbortController.signal, config.signal]
        : [clientAbortSignal, requestAbortController.signal]
    )
    const timeoutMs = config?.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS
    const timeoutTimer = setTimeout(() => {
      requestAbortController.abort(new DOMException('Matrix request timed out', 'AbortError'))
    }, timeoutMs)
    signal.addEventListener('abort', () => clearTimeout(timeoutTimer), { once: true })

    try {
      const deadline = Date.now() + timeoutMs
      for (let attempt = 0; ; attempt++) {
        let response: Response
        try {
          response = await fetch(url, {
            method,
            headers,
            body: data !== undefined ? JSON.stringify(data) : undefined,
            signal
          })
        } catch (error) {
          if (!config?.signal?.aborted && !clientAbortSignal.aborted) {
            logger.error('send', (error as Error).name, (error as Error).message)
          }
          throw error
        }

        const payload = await this.parseBody<T>(response)

        if (response.ok) {
          return payload
        }

        const failure = new MatrixRequestError(
          response.status,
          payload,
          readRetryAfterMs(response, payload)
        )
        const delay = rateLimitDelay(failure, attempt)
        // A wait that would outlast the request timeout reports the 429, not a timeout.
        if (delay === undefined || Date.now() + delay >= deadline) {
          logger.error('send', String(response.status), response.statusText, payload)
          throw failure
        }
        logger.warn('send', `rate limited, retrying in ${Math.round(delay)} ms`)
        await waitForRetry(delay, signal, config?.onRetryWaitChange)
      }
    } finally {
      clearTimeout(timeoutTimer)
    }
  }

  private async parseBody<T>(response: Response): Promise<T> {
    const text = await response.text()
    if (!text) {
      return undefined as unknown as T
    }
    try {
      return JSON.parse(text) as T
    } catch {
      return text as unknown as T
    }
  }

  private buildUrl(base: string, endpoint: string, params?: object): string {
    const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`
    let url = `${base}${path}`
    if (params) {
      const search = new URLSearchParams()
      Object.entries(params).forEach(([key, value]: [string, unknown]) => {
        if (value !== undefined) {
          search.append(key, String(value))
        }
      })

      const query = search.toString()
      if (query) {
        url += `?${query}`
      }
    }

    return url
  }

  /**
   * Construct API URL
   */
  private apiUrl(...parts: string[]): string {
    const apiBase = this.baseUrl.endsWith('/') ? this.baseUrl.slice(0, -1) : this.baseUrl

    const apiParts = parts.map((path) => (path.startsWith('/') ? path.slice(1) : path))

    return [apiBase, ...apiParts].join('/')
  }
}
