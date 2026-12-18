import { sha256 } from '@noble/hashes/sha2.js'
import bs58check from 'bs58check'
import { decodeBase58, encodeBase58 } from './utils/base58'
import { SerializerSizeLimitError } from './errors/SerializerSizeLimitError'

// Keep the existing lightweight path for small pairing and control messages.
const largePayloadBytes = 1024
const checksumBytes = 4
const largeWireDigits = Math.ceil(((largePayloadBytes + checksumBytes) * 8) / Math.log2(58))
// Base58 conversion time grows faster than linearly with length. Peers control the
// strings passed to deserialize, so cap the wire format at 1 MiB. On Node 24, decoding
// 1, 2 and 4 MiB strings took about 0.9, 3.4 and 13 s; encoding the largest accepted
// message (767,813 bytes, ~750 KiB of JSON) took about 5 s.
const maxEncodedLength = 1024 * 1024
const maxSerializedBytes = Math.floor((maxEncodedLength * Math.log2(58)) / 8) - checksumBytes

function checksum(payload: Uint8Array): Buffer {
  // Hash Buffers through a plain Uint8Array view instead of copying them first.
  const view =
    payload.constructor === Uint8Array
      ? payload
      : new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)

  return Buffer.from(sha256(sha256(view)).subarray(0, checksumBytes))
}

/**
 * @internalapi
 *
 * The Serializer is used to serialize / deserialize JSON objects and encode them with bs58check
 */
export class Serializer {
  /**
   * Serialize and bs58check encode an object
   *
   * @param message JSON object to serialize
   */
  public async serialize(message: unknown): Promise<string> {
    const str = JSON.stringify(message)

    const bytes = Buffer.from(str)
    if (bytes.length > maxSerializedBytes) {
      throw new SerializerSizeLimitError('serialize', maxSerializedBytes, bytes.length)
    }
    if (bytes.length < largePayloadBytes) {
      return bs58check.encode(bytes)
    }

    return encodeBase58(Buffer.concat([bytes, checksum(bytes)]))
  }

  /**
   * Deserialize a bs58check encoded string
   *
   * @param encoded String to be deserialized
   */
  public async deserialize(encoded: string): Promise<unknown> {
    if (typeof encoded !== 'string') {
      throw new Error('Encoded payload needs to be a string')
    }
    if (encoded.length > maxEncodedLength) {
      throw new SerializerSizeLimitError('deserialize', maxEncodedLength, encoded.length)
    }

    if (encoded.length >= largeWireDigits) {
      const raw = decodeBase58(encoded)
      const payloadLength = raw.length - checksumBytes
      const expected = checksum(raw.subarray(0, payloadLength))
      if (raw.readUInt32BE(payloadLength) !== expected.readUInt32BE(0)) {
        throw new Error('Invalid checksum')
      }

      return JSON.parse(raw.toString('utf8', 0, payloadLength))
    }
    const decodedBytes = bs58check.decode(encoded)
    const jsonString = Buffer.from(decodedBytes).toString('utf8')

    return JSON.parse(jsonString)
  }
}
