import { describe, expect, it } from 'vitest'

import { splitTwo } from '@/features/plans/plan-dialogs'

const op = (first: 'to' | 'field', delimiter = ' - ') =>
  ({ op: 'split', field: 'title', to: 'artist', delimiter, first }) as const

describe('splitTwo (the server rule in batch.py split_two)', () => {
  it('takes the artist from before the first separator', () => {
    expect(splitTwo('cr - stained blue - live', op('to'))).toEqual(['stained blue - live', 'cr'])
  })
  it('takes the artist from after the last separator when the title comes first', () => {
    expect(splitTwo('stained blue - live - cr', op('field'))).toEqual(['stained blue - live', 'cr'])
  })
  it('leaves titles without the separator or with an empty side', () => {
    expect(splitTwo('stained blue', op('to'))).toBeNull()
    expect(splitTwo(' - stained blue', op('to'))).toBeNull()
    expect(splitTwo('a / b', op('to', ' / '))).toEqual(['b', 'a'])
  })
})
