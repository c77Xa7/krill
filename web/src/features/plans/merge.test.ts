import { compareAlbums } from './merge'

const album = (title: string, album_artist: string, track_count = 1) => ({ title, album_artist, track_count })
const track = (tags: Record<string, string>) => ({
  tags: Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, [v]])),
})

describe('compareAlbums', () => {
  it('names the tags that keep albums apart, with the biggest album’s value', () => {
    const a = track({ album: 'Mix', albumartist: 'Band, The', genre: 'Rock', tracknumber: '2/3' })
    const b = track({ album: 'Mix', albumartist: 'The Band', genre: 'Rock', tracknumber: '1' })
    const c = track({ album: 'Mix', albumartist: 'The Band', genre: 'Pop', tracknumber: '3' })
    const got = compareAlbums([album('Mix', 'Band, The'), album('Mix', 'The Band', 2)], [[a], [b, c]])
    expect(got.apart).toEqual({ albumartist: 'The Band' })
    expect(got.differ.albumartist).toEqual([
      { albums: [1], value: 'Band, The' },
      { albums: [2], value: 'The Band' },
    ])
    expect(got.differ.genre.map((d) => d.value)).toEqual(['Rock', null])
    expect(got.differ.genre[1].mixed).toBe('Rock, Pop')
    expect(got.differ).not.toHaveProperty('tracknumber')
    expect(got.differ).not.toHaveProperty('album')
    expect(got.sameNumbers).toBe(false)
  })

  it('counts an empty album artist as what the album is shown as', () => {
    const got = compareAlbums(
      [album('Mix', 'Ann'), album('Mix', 'Bob', 2)],
      [[track({ album: 'Mix', tracknumber: '1' })], [track({ album: 'Mix', tracknumber: '1/9' })]],
    )
    expect(got.apart).toEqual({ albumartist: 'Bob' })
    expect(got.differ.albumartist).toEqual([
      { albums: [1], value: '', shownAs: 'Ann' },
      { albums: [2], value: '', shownAs: 'Bob' },
    ])
    expect(got.sameNumbers).toBe(true)
  })

  it('finds different MusicBrainz releases, but not one that only some tracks have', () => {
    const t = (id?: string) =>
      track({ album: 'Mix', albumartist: 'A', ...(id && { musicbrainz_albumid: id }) })
    const albums = [album('Mix', 'A', 3), album('Mix', 'A')]
    expect(compareAlbums(albums, [[t('x'), t('x'), t('y')], [t('z')]]).apart).toEqual({
      musicbrainz_albumid: 'x',
    })
    expect(compareAlbums(albums, [[t('x'), t(), t('y')], [t()]]).apart).toEqual({})
  })
})
