import {
  assertSignPayloadConsistent,
  SignPayloadConsistencyError
} from '../../src/utils/sign-payload'

describe('assertSignPayloadConsistent', () => {
  describe('operation signing type', () => {
    it('accepts valid even-length hex starting with 03 and strips optional 0x', () => {
      expect(assertSignPayloadConsistent('operation', '03abcdef')).toBe('03abcdef')
      expect(assertSignPayloadConsistent('operation', '0x03ABCDEF')).toBe('03ABCDEF')
      expect(assertSignPayloadConsistent('operation', '0X0300')).toBe('0300')
    })

    it.each(['', '05abcdef', '03abc', '03zzzz', '03abcd ', '03abcd\n', 'hello'])(
      'rejects invalid operation payload %j',
      (payload) => {
        expect(() => assertSignPayloadConsistent('operation', payload)).toThrow(
          SignPayloadConsistencyError
        )
        try {
          assertSignPayloadConsistent('operation', payload)
        } catch (error) {
          expect(error).toBeInstanceOf(SignPayloadConsistencyError)
          expect((error as SignPayloadConsistencyError).code).toBe('PARAMETERS_INVALID')
        }
      }
    )
  })

  describe('micheline signing type', () => {
    it('accepts valid even-length hex starting with 05 and strips optional 0x', () => {
      expect(assertSignPayloadConsistent('micheline', '05010000000474657374')).toBe(
        '05010000000474657374'
      )
      expect(assertSignPayloadConsistent('micheline', '0x0501')).toBe('0501')
    })

    it.each(['', '03abcdef', '05abc', '05zzzz', '05abcd ', 'hello'])(
      'rejects invalid micheline payload %j',
      (payload) => {
        expect(() => assertSignPayloadConsistent('micheline', payload)).toThrow(
          SignPayloadConsistencyError
        )
      }
    )
  })

  describe('raw signing type', () => {
    it('accepts normal raw text or non-03 hex unchanged', () => {
      expect(assertSignPayloadConsistent('raw', 'Hello Tezos')).toBe('Hello Tezos')
      expect(assertSignPayloadConsistent('raw', '05010000000474657374')).toBe(
        '05010000000474657374'
      )
      expect(assertSignPayloadConsistent('raw', '03')).toBe('03')
    })

    it.each([
      '',
      '03ab',
      '03abcd',
      '0x03abcd',
      '0X03AB',
      '03abcd ',
      '03abcd\n',
      '03abc',
      '03abcdzz'
    ])('rejects empty or 03-prefixed raw payload %j', (payload) => {
      expect(() => assertSignPayloadConsistent('raw', payload)).toThrow(SignPayloadConsistencyError)
    })

    it.each(['01abcd', '02abcd', '11abcd', '12abcd', '13abcd', '0x11abcd'])(
      'accepts consensus watermark prefix %j with a warning',
      (payload) => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        expect(assertSignPayloadConsistent('raw', payload)).toBe(payload)
        expect(warnSpy).toHaveBeenCalledTimes(1)
        warnSpy.mockRestore()
      }
    )
  })

  describe('unknown or non-string signing types and payloads', () => {
    it.each([undefined, null, '', 'unknown', 'RAW', 123, {}])(
      'rejects unsupported signingType %j with SIGNATURE_TYPE_NOT_SUPPORTED',
      (signingType) => {
        try {
          assertSignPayloadConsistent(signingType, 'hello')
          expect.unreachable('Expected SignPayloadConsistencyError')
        } catch (error) {
          expect(error).toBeInstanceOf(SignPayloadConsistencyError)
          expect((error as SignPayloadConsistencyError).code).toBe('SIGNATURE_TYPE_NOT_SUPPORTED')
        }
      }
    )

    it('rejects non-string payload with PARAMETERS_INVALID', () => {
      try {
        assertSignPayloadConsistent('raw', 12345 as unknown as string)
        expect.unreachable('Expected SignPayloadConsistencyError')
      } catch (error) {
        expect(error).toBeInstanceOf(SignPayloadConsistencyError)
        expect((error as SignPayloadConsistencyError).code).toBe('PARAMETERS_INVALID')
      }
    })
  })
})
