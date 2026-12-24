import { describe, expect, it } from 'vitest'
import { MichelineMichelsonV1Expression } from '../src'

describe('MichelineMichelsonV1Expression', () => {
  it('accepts primitives that the protocol added since version 008', () => {
    const expressions: MichelineMichelsonV1Expression[] = [
      { prim: 'UNPAIR' },
      { prim: 'ticket', args: [{ prim: 'never' }] },
      { prim: 'Ticket' },
      { prim: 'view' },
      { prim: 'constant', args: [{ string: 'expr' }] }
    ]
    // @ts-expect-error A primitive that the protocol does not have is still rejected.
    const unknown: MichelineMichelsonV1Expression = { prim: 'UNPAIRS' }

    expect(expressions).toHaveLength(5)
    expect(unknown).toBeDefined()
  })
})
