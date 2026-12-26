import { settle } from './sheet-grip'

it('rests at its own height or full, and closes when dragged below its own', () => {
  expect(settle(400, 400, 800, 'own')).toBe('own')
  expect(settle(430, 400, 800, 'own')).toBe('own')
  expect(settle(500, 400, 800, 'own')).toBe('full')
  expect(settle(330, 400, 800, 'own')).toBe('close')
  // From full: a little keeps it, more puts it back, a long way closes it.
  expect(settle(770, 400, 800, 'full')).toBe('full')
  expect(settle(500, 400, 800, 'full')).toBe('own')
  expect(settle(100, 400, 800, 'full')).toBe('close')
})
