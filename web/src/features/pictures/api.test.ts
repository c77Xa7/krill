import { describe, expect, it } from 'vitest'

import { googleQuery, googleUrl, webSearches } from '@/features/pictures/api'
import { pictureKey } from '@/features/pictures/picture'

describe('pictures', () => {
  it('asks Google for the item the way the menus say', () => {
    expect(googleQuery('album', 'Selected Ambient Works', 'Aphex Twin')).toBe(
      'Aphex Twin - Selected Ambient Works',
    )
    expect(googleQuery('album', 'Untitled', null)).toBe('Untitled')
    expect(googleQuery('label', 'The Trilogy Tapes')).toBe('The Trilogy Tapes record label')
    expect(googleQuery('artist', 'Burial')).toBe('Burial artist')
    expect(googleUrl('a & b')).toBe('https://www.google.com/search?q=a%20%26%20b')
    expect(googleUrl('x', true)).toBe('https://www.google.com/search?tbm=isch&q=x')
  })

  it('links each kind of item to the same kind on other sites', () => {
    const at = (site: string, ...item: Parameters<typeof webSearches>) =>
      webSearches(...item).find((s) => s.label === `Search ${site}`)?.href
    expect(webSearches('album', 'Untrue', 'Burial').map((s) => s.label)).toEqual([
      'Search Google',
      'Search Google Images',
      'Search Bandcamp',
      'Search Discogs',
      'Search RYM',
      'Search Spotify',
    ])
    expect(at('Bandcamp', 'album', 'A & B', 'C')).toBe(
      'https://bandcamp.com/search?q=C%20A%20%26%20B&item_type=a',
    )
    expect(at('Discogs', 'artist', 'Burial')).toBe('https://www.discogs.com/search/?q=Burial&type=artist')
    expect(at('Spotify', 'label', 'Warp')).toBe('https://open.spotify.com/search/label%3A%22Warp%22')
  })

  it('keys names the way the server does', () => {
    expect(pictureKey('  Ninja   Tune ')).toBe('ninja tune')
  })
})
