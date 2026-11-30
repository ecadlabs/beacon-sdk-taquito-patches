export type SignPayloadConsistencyErrorCode = 'PARAMETERS_INVALID' | 'SIGNATURE_TYPE_NOT_SUPPORTED'

export class SignPayloadConsistencyError extends Error {
  public readonly code: SignPayloadConsistencyErrorCode

  constructor(code: SignPayloadConsistencyErrorCode, message: string) {
    super(message)
    this.name = 'SignPayloadConsistencyError'
    this.code = code
  }
}

const EVEN_HEX_RE = /^[0-9a-fA-F]+$/
const RAW_OPERATION_WATERMARK_RE = /^(?:0x)?03[0-9a-fA-F]{2}/i
const RAW_CONSENSUS_WATERMARK_RE = /^(?:0x)?(?:01|02|11|12|13)[0-9a-fA-F]{2}/i

const stripOptionalHexPrefix = (value: string): string =>
  value.startsWith('0x') || value.startsWith('0X') ? value.slice(2) : value

/**
 * Validate that a TZIP-10 sign_payload_request payload is consistent with its signingType.
 *
 * Returns the normalized payload (with any optional leading `0x` stripped for `operation`
 * and `micheline` payloads; `raw` payloads are returned unchanged).
 */
export function assertSignPayloadConsistent(signingType: unknown, payload: unknown): string {
  if (signingType !== 'raw' && signingType !== 'operation' && signingType !== 'micheline') {
    throw new SignPayloadConsistencyError(
      'SIGNATURE_TYPE_NOT_SUPPORTED',
      `Unsupported signing type "${String(signingType)}". Expected "raw", "operation", or "micheline".`
    )
  }

  if (typeof payload !== 'string' || payload.length === 0) {
    throw new SignPayloadConsistencyError(
      'PARAMETERS_INVALID',
      'Sign payload must be a non-empty string.'
    )
  }

  if (signingType === 'operation') {
    const bare = stripOptionalHexPrefix(payload)
    if (bare.length < 2 || bare.length % 2 !== 0 || !EVEN_HEX_RE.test(bare)) {
      throw new SignPayloadConsistencyError(
        'PARAMETERS_INVALID',
        'When using signing type "operation", the payload must be even-length hexadecimal.'
      )
    }
    if (!bare.startsWith('03')) {
      throw new SignPayloadConsistencyError(
        'PARAMETERS_INVALID',
        'When using signing type "operation", the payload must start with prefix "03".'
      )
    }

    return bare
  }

  if (signingType === 'micheline') {
    const bare = stripOptionalHexPrefix(payload)
    if (bare.length < 2 || bare.length % 2 !== 0 || !EVEN_HEX_RE.test(bare)) {
      throw new SignPayloadConsistencyError(
        'PARAMETERS_INVALID',
        'When using signing type "micheline", the payload must be even-length hexadecimal.'
      )
    }
    if (!bare.startsWith('05')) {
      throw new SignPayloadConsistencyError(
        'PARAMETERS_INVALID',
        'When using signing type "micheline", the payload must start with prefix "05".'
      )
    }

    return bare
  }

  // signingType === 'raw'
  if (RAW_OPERATION_WATERMARK_RE.test(payload)) {
    throw new SignPayloadConsistencyError(
      'PARAMETERS_INVALID',
      'Refusing "raw" sign payload starting with Tezos operation watermark "03". Use signing type "operation" instead.'
    )
  }

  if (RAW_CONSENSUS_WATERMARK_RE.test(payload)) {
    // eslint-disable-next-line no-console
    console.warn(
      '[Beacon] "raw" sign payload starts with a Tezos consensus watermark prefix (01/02/11/12/13).'
    )
  }

  return payload
}
