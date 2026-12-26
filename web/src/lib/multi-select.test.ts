import { describe, expect, it } from 'vitest'

import { clickSelect, type Mods, type Selection } from '@/lib/multi-select'

const none = { ctrlKey: false, metaKey: false, shiftKey: false }
const ids = [10, 11, 12, 13, 14]
const empty: Selection = { ids: new Set(), anchor: null }

/** clickSelect for a selection click, which always returns a selection. */
function pick(sel: Selection, index: number, e: Partial<Mods>): Selection {
  const next = clickSelect(sel, ids, index, { ...none, ...e })
  if (!next) throw new Error('not a selection click')
  return next
}

describe('clickSelect', () => {
  it('leaves plain clicks to the item', () => {
    expect(clickSelect(empty, ids, 1, none)).toBeNull()
  })
  it('toggles with Ctrl or Cmd', () => {
    const a = pick(empty, 1, { ctrlKey: true })
    expect([...a.ids]).toEqual([11])
    const b = pick(a, 3, { metaKey: true })
    expect([...b.ids].sort()).toEqual([11, 13])
    expect([...pick(b, 1, { ctrlKey: true }).ids]).toEqual([13])
  })
  it('adds the range from the last clicked item with Shift', () => {
    const a = pick(empty, 3, { ctrlKey: true })
    expect([...pick(a, 1, { shiftKey: true }).ids].sort()).toEqual([11, 12, 13])
    // A re-sorted list: the range starts at the same item, wherever it is now.
    const sorted = clickSelect(a, [13, 14, 10, 11, 12], 1, { ...none, shiftKey: true })
    expect([...(sorted?.ids ?? [])].sort()).toEqual([13, 14])
    // Shift with nothing clicked before selects just that item.
    expect([...pick(empty, 4, { shiftKey: true }).ids]).toEqual([14])
  })
})

describe('a selection started by touch and hold', () => {
  const held: Selection = { ids: new Set([11]), anchor: 11, taps: true }
  it('takes plain taps until nothing is left, then opens items again', () => {
    const two = pick(held, 3, {})
    expect([...two.ids].sort()).toEqual([11, 13])
    const none = pick(pick(two, 1, {}), 3, {})
    expect(none.ids.size).toBe(0)
    expect(clickSelect(none, ids, 0, { ctrlKey: false, metaKey: false, shiftKey: false })).toBeNull()
  })
})
