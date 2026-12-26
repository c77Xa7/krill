import { afterEach, expect, test } from 'vitest'

import { findTile, opensOrLeavesItem } from './item-transition'

afterEach(() => (document.body.innerHTML = ''))

test('only opening or leaving an album, artist, label or playlist page moves its picture', () => {
  expect(opensOrLeavesItem('/albums', '/albums/12')).toBe(true)
  expect(opensOrLeavesItem('/labels/Warp%20Records', '/labels')).toBe(true)
  expect(opensOrLeavesItem('/albums', '/labels')).toBe(false)
  expect(opensOrLeavesItem('/playlists', '/playlists/3')).toBe(true)
  expect(opensOrLeavesItem('/tracks', '/tracks/3')).toBe(false)
  expect(opensOrLeavesItem('/labels/A%26B', '/labels/A&B')).toBe(false) // the same page
})

test('finds the picture by its link, however the address is escaped, if it is on screen', () => {
  document.body.innerHTML =
    '<a href="/labels/Don\'t%20(Stop)"><div data-tile></div></a><a href="/labels/Other"><div data-tile></div></a>'
  const [tile, other] = document.querySelectorAll<HTMLElement>('[data-tile]')
  tile.getBoundingClientRect = () => new DOMRect(0, 10, 100, 100)
  other.getBoundingClientRect = () => new DOMRect(0, 5000, 100, 100)
  expect(findTile('/labels/Don%27t%20(Stop)')).toBe(tile)
  expect(findTile('/labels/Other')).toBeUndefined()
})
