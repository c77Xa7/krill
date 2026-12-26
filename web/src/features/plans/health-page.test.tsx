import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import { Toaster } from '@/components/ui/sonner'
import { serverUrlStore, tokenStore } from '@/lib/connection'

import { HealthPage } from './health-page'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const finding = (kind: string, summary: string, extra: object = {}) => ({
  kind,
  summary,
  track_ids: [1, 2],
  album_id: null,
  detail: {},
  fix: null,
  ...extra,
})
const REPORT = {
  counts: { mixed_years: 1, missing_tag: 2, duplicate: 1 },
  findings: [
    finding('mixed_years', '“A” has 2 years', { album_id: 4 }),
    finding('missing_tag', '2 tracks without title', {
      detail: { field: 'title' },
      fix: { kind: 'batch', track_ids: [1, 2], ops: [] },
    }),
    finding('missing_tag', '1 track without composer', { detail: { field: 'composer' } }),
    finding('duplicate', '“Song”: 2 files of the same track', {
      detail: { files: [{ path: 'a.flac', quality: 'FLAC 16-bit 44.1 kHz' }] },
    }),
  ],
  missing: { title: 2, album: 0, label: 5, composer: 1 },
}
const TRACKS = [1, 2].map((id) => ({
  id,
  title: `Song ${id}`,
  file_name: `${id}.mp3`,
  artist: 'Ann',
  album: 'One',
  path: `Ann/One/${id}.mp3`,
  has_art: false,
}))
const PREVIEW = {
  tracks: 3,
  albums: 1,
  left: 2,
  bytes: 5_000_000,
  in_playlists: 1,
  permanent: false,
  more: false,
  examples: ['a.mp3 (MP3 128 kbps)'],
}

function open() {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const posted: [string, unknown][] = []
  let lookup: object | null = null
  const settings = { health_required_fields: ['title', 'album', 'label', 'composer'], organiser_pattern: '' }
  let checked = settings.health_required_fields
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const req = input as Request
    const { pathname } = new URL(req.url)
    if (req.method !== 'GET') posted.push([pathname, await req.json().catch(() => null)])
    if (pathname === '/api/library/settings') {
      if (req.method === 'PUT') checked = (posted.at(-1)?.[1] as typeof settings).health_required_fields
      return json({ ...settings, health_required_fields: checked })
    }
    if (pathname === '/api/tracks/query') return json({ items: TRACKS, next_cursor: null })
    if (pathname === '/api/plans/batch') return json({ id: 8, options: {} }, 201)
    if (pathname === '/api/library/health-report') return json(REPORT)
    if (pathname === '/api/library/health-fix/preview') return json(PREVIEW)
    if (pathname === '/api/library/health-fix') return json({ id: 7, options: { permanent: false } }, 201)
    if (pathname === '/api/library/health-lookup') {
      if (req.method === 'POST') {
        lookup = {
          id: 9,
          type: 'health_lookup',
          status: 'running',
          progress: { done: 1, total: 4, found: 1 },
          cancel_requested: false,
          created_at: new Date(Date.now() - 1000).toISOString(),
        }
        return json(lookup, 202)
      }
      return json(lookup)
    }
    return json({ detail: 'Not found' }, 404)
  })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <HealthPage />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return posted
}
const section = async (name: string) =>
  (await screen.findByText(name, { selector: 'summary' })).closest('details') as HTMLDetailsElement

it('folds every kind of finding, and lets one or all of a kind be fixed', async () => {
  const posted = open()
  const years = await section('Mixed Years in an Album')
  expect(years.open).toBe(false)
  const user = userEvent.setup()
  await user.click(within(years).getByRole('button', { name: 'Fix all…', hidden: true }))
  const dialog = await screen.findByRole('dialog', { name: 'Fix All Mixed Years' })
  await user.click(within(dialog).getByRole('radio', { name: 'The earliest year' }))
  expect(await within(dialog).findByText('Changes 3 files on 1 album')).toBeInTheDocument()
  await user.click(within(dialog).getByRole('button', { name: 'Apply' }))
  await waitFor(() =>
    expect(posted).toContainEqual([
      '/api/library/health-fix',
      { kind: 'mixed_years', choice: 'lowest', across_albums: false },
    ]),
  )
  await waitFor(() => expect(posted.some(([p]) => p === '/api/plans/7/approve')).toBe(true))
})

it('asks which duplicate stays and says what is deleted', async () => {
  const posted = open()
  const user = userEvent.setup()
  const dups = await section('Duplicates')
  expect(within(dups).getByText('FLAC 16-bit 44.1 kHz')).toBeInTheDocument()
  await user.click(within(dups).getByRole('button', { name: 'Delete duplicates…', hidden: true }))
  const dialog = await screen.findByRole('dialog', { name: 'Delete Duplicates' })
  await user.click(within(dialog).getByRole('radio', { name: /^The lower quality file/ }))
  expect(await within(dialog).findByText('Deletes 3 files on 1 album (5.0 MB)')).toBeInTheDocument()
  expect(within(dialog).getByText('1 of these files is in a playlist and will leave it.')).toBeInTheDocument()
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
  await waitFor(() =>
    expect(posted).toContainEqual([
      '/api/library/health-fix',
      { kind: 'duplicate', choice: 'lower', across_albums: false },
    ]),
  )
})

it('keeps the duplicate at the bitrate asked for, or goes lower from there', async () => {
  const posted = open()
  const user = userEvent.setup()
  const dups = await section('Duplicates')
  await user.click(within(dups).getByRole('button', { name: 'Delete duplicates…', hidden: true }))
  const dialog = await screen.findByRole('dialog', { name: 'Delete Duplicates' })
  expect(within(dialog).getByRole('radio', { name: 'The one at the bitrate I want' })).toBeChecked()
  expect(within(dialog).getByRole('combobox', { name: 'Bitrate I want' })).toHaveValue('320')
  await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Bitrate I want' }), '256')
  await user.click(within(dialog).getByRole('radio', { name: 'Go lower' }))
  await within(dialog).findByText('Deletes 3 files on 1 album (5.0 MB)')
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
  await waitFor(() =>
    expect(posted).toContainEqual([
      '/api/library/health-fix',
      { kind: 'duplicate', choice: 'lower', bitrate: 256, across_albums: false },
    ]),
  )
})

it('looks missing tags up on MusicBrainz, and shows how far it is', async () => {
  const posted = open()
  const user = userEvent.setup()
  const tags = await section('Missing Tags')
  // Composer is not a tag MusicBrainz can fill in here.
  await user.click(within(tags).getByRole('button', { name: 'Fix all…', hidden: true }))
  const dialog = await screen.findByRole('dialog', { name: 'Fill In Missing Tags: Title' })
  expect(within(dialog).getByRole('radio', { name: /^The file names/ })).toBeChecked()
  await user.click(within(dialog).getByRole('radio', { name: /^Look them up on MusicBrainz/ }))
  await user.click(within(dialog).getByRole('button', { name: 'Look up' }))
  expect(await screen.findByText('Looking up on MusicBrainz: 1 found so far')).toBeInTheDocument()
  expect(posted).toContainEqual(['/api/library/health-lookup', { what: 'missing_tag', fields: ['title'] }])
})

it('picks the tags to check, with how many tracks lack each', async () => {
  const posted = open()
  const user = userEvent.setup()
  const tags = await section('Missing Tags')
  await user.click(await within(tags).findByRole('button', { name: 'Remove Composer', hidden: true }))
  await waitFor(() =>
    expect(posted).toContainEqual([
      '/api/library/settings',
      { health_required_fields: ['title', 'album', 'label'] },
    ]),
  )
  // Off the list it is offered again, with its count.
  expect(
    await within(tags).findByRole('button', { name: 'Add Composer, 1 track without', hidden: true }),
  ).toBeInTheDocument()
})

it('fills several missing tags in from MusicBrainz in one go', async () => {
  const posted = open()
  const user = userEvent.setup()
  const tags = await section('Missing Tags')
  await user.click(
    await within(tags).findByRole('button', { name: 'Fill in from MusicBrainz…', hidden: true }),
  )
  const dialog = await screen.findByRole('dialog', { name: 'Fill In from MusicBrainz' })
  // Not album (no track lacks it), nor composer (MusicBrainz's releases don't say).
  expect(within(dialog).getAllByRole('checkbox')).toHaveLength(2)
  await user.click(within(dialog).getByRole('checkbox', { name: /^Title/ }))
  await user.click(within(dialog).getByRole('checkbox', { name: /^Title/ }))
  await user.click(within(dialog).getByRole('button', { name: 'Look up' }))
  await waitFor(() =>
    expect(posted).toContainEqual([
      '/api/library/health-lookup',
      { what: 'missing_tag', fields: ['label', 'title'] },
    ]),
  )
})

it('fixes a missing tag by hand, track by track', async () => {
  const posted = open()
  const user = userEvent.setup()
  const tags = await section('Missing Tags')
  await user.click(within(tags).getAllByRole('button', { name: 'Fix by hand…', hidden: true })[0])
  const dialog = await screen.findByRole('dialog', { name: 'Fix by Hand: Title' })
  // The batch edit first, with the tag filled in; then a box for each track.
  expect(within(dialog).getByRole('combobox', { name: 'Field for operation 1' })).toHaveValue('title')
  await user.click(within(dialog).getByRole('radio', { name: 'Track by track' }))
  const first = await within(dialog).findByRole('combobox', { name: 'Title of Song 1' })
  expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled()
  await user.type(first, 'Intro{Enter}')
  expect(within(dialog).getByRole('combobox', { name: 'Title of Song 2' })).toHaveFocus()
  expect(within(dialog).getByText('1 track filled in')).toBeInTheDocument()
  await user.click(within(dialog).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(posted.some(([p]) => p === '/api/plans/8/approve')).toBe(true))
  expect(posted.find(([p]) => p === '/api/plans/batch')?.[1]).toMatchObject({
    target: { track_ids: [1] },
    ops: [{ op: 'each', field: 'title', values: { 1: 'Intro' } }],
  })
})
