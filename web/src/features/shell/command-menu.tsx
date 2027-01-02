import { useQuery } from '@tanstack/react-query'
import { Command } from 'cmdk'
import {
  Bot,
  CalendarDays,
  Disc3,
  Headphones,
  LayoutList,
  ListMusic,
  Music,
  Radio,
  Rss,
  Search,
  Settings,
  Tag,
  User,
} from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'

import { ask } from '@/features/assistant/store'
import { quickSearch } from '@/features/library/api'
import { LIBRARY_TABS, LOCAL_TABS } from '@/features/settings/library-tabs'
import { openAssistant } from '@/features/shell/context-panel'
import { isLocal, useLocal } from '@/lib/connection'
import { desktopSystem, isAppShell, isDesktop } from '@/lib/platform'
import { isOwner, mayEdit } from '@/lib/profile'

const TAB_KEYWORDS: Record<string, string> = {
  '/albums': 'library home',
  '/labels': 'record label',
  '/radio': 'stations live internet streams',
  '/mixes': 'dj sets shows soundcloud mixcloud',
  '/new-releases': 'upcoming deezer apple musicbrainz',
}

// Every library tab, then the other pages, by name and a few words people may type instead.
const PAGES: { label: string; to: string; keywords?: string; needs?: () => boolean }[] = [
  ...LIBRARY_TABS.map((t) => ({ ...t, keywords: TAB_KEYWORDS[t.to] })),
  { label: 'Mixes Feed', to: '/mixes?view=feed', keywords: 'soundcloud uploads followed accounts' },
  { label: 'Settings', to: '/settings', keywords: 'preferences options' },
  { label: 'Assistant', to: '/assistant', keywords: 'ai chat ask help' },
  { label: 'Now Playing', to: '/now-playing', keywords: 'player queue' },
  {
    label: 'Play History',
    to: '/play-history',
    keywords: 'recently played statistics stats most played top listening',
  },
  { label: 'Health', to: '/health', keywords: 'issues problems missing tags duplicates', needs: mayEdit },
  { label: 'Tidy Values', to: '/tidy', keywords: 'merge spellings clean genres', needs: mayEdit },
  { label: 'History', to: '/history', keywords: 'undo changes log plans review failed', needs: mayEdit },
  { label: 'Jobs', to: '/jobs', keywords: 'admin errors logs storage disk background', needs: isOwner },
  {
    label: 'Import from MusicBee',
    to: '/import/musicbee',
    keywords: 'ratings play counts playlists',
    needs: isOwner,
  },
]

// Each Settings section, with the labels of its controls, so a search for "bitrate" finds Transcoding.
const SETTINGS: { label: string; keywords: string; desktop?: true; needs?: () => boolean }[] = [
  { label: 'Appearance', keywords: 'theme accent colour color dark light mode' },
  { label: 'Animations', keywords: 'motion animation reduced motion transitions' },
  { label: 'Library Tabs', keywords: 'hide show tabs order radio opens in default view list grid map' },
  {
    label: 'Your Sign-In',
    keywords:
      'username rename password pin biometrics fingerprint face windows hello touch id no sign-in login security',
  },
  {
    label: 'Profiles',
    keywords: 'users accounts family add profile people read only edit delete permissions',
    needs: isOwner,
  },
  { label: 'Library Folders', keywords: 'roots music folders add remove rename mount', needs: isOwner },
  {
    label: 'Scanning',
    keywords:
      'loudness volume levelling replaygain scan rescan interval schedule watch hash recent scans errors',
    needs: isOwner,
  },
  { label: 'Genres, Moods and Styles', keywords: 'genre mood style list vocabulary rename', needs: isOwner },
  {
    label: 'Pictures',
    keywords: 'find artist label album artwork covers images online',
    needs: isOwner,
  },
  {
    label: 'Lyrics and Artists',
    keywords: 'online lrclib words biography wikipedia similar deezer',
    needs: isOwner,
  },
  {
    label: 'Import from MusicBee',
    keywords: 'musicbee ratings play counts playlists import',
    needs: isOwner,
  },
  {
    label: 'Import from STATIC',
    keywords: 'radio app backup zip stations mixes move over import',
    needs: () => isLocal() || isOwner(),
  },
  { label: 'Changing Files', keywords: 'read-only write tags allow file changes', needs: isOwner },
  {
    label: 'Organising and Suggestions',
    keywords: 'organise auto-organise folder path template naming path tokens field names tag names',
    needs: isOwner,
  },
  { label: 'Converting New Files', keywords: 'auto-convert formats convert new files', needs: isOwner },
  {
    label: 'Ratings and Play Statistics',
    keywords: 'rating play count storage mode file database both',
    needs: isOwner,
  },
  {
    label: 'Playback',
    keywords: 'replaygain pre-amp gapless crossfade volume auto-dj endless autoplay similar',
  },
  { label: 'Transcoding', keywords: 'bitrate format cache size this device server transcodes' },
  { label: 'Scrobbling', keywords: 'last.fm lastfm listenbrainz user token scrobble' },
  { label: 'Assistant', keywords: 'ai openrouter api key model ask without asking' },
  { label: 'Subsonic Apps', keywords: 'app passwords credentials sign in device name' },
  { label: 'SoundCloud', keywords: 'client id secret follow accounts feed uploads mixes' },
  { label: 'Apps and Devices', keywords: 'signed-in devices sign out android windows phone' },
  { label: `${desktopSystem()} App`, keywords: 'desktop tray start', desktop: true },
  { label: 'Shared Links', keywords: 'share album link public expire revoke', needs: isOwner },
  { label: 'Suggest a Feature', keywords: 'feature request idea wish feedback' },
  { label: 'Updates', keywords: 'check for update new version download google play', needs: isAppShell },
  { label: 'Changes', keywords: 'version history what is new changelog updates release' },
  { label: 'Backups', keywords: 'backup database time keep days retention restore', needs: isOwner },
]

// What there is without a server (decision 210).
const LOCAL_PAGES = [...LOCAL_TABS, '/settings']
const LOCAL_SETTINGS = [
  'Appearance',
  'Animations',
  'Library Tabs',
  'Import from STATIC',
  'Suggest a Feature',
  'Updates',
  'Changes',
]

/** The hash that opens a Settings section's dialog (see SettingsGroup). */
const settingsHash = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-')

const matches = (q: string, ...text: (string | undefined)[]) =>
  !q || text.some((t) => t?.toLowerCase().includes(q.toLowerCase()))

let openMenu: (() => void) | null = null
/** Open the command menu from a button (it also opens with Ctrl+K or Cmd+K). */
export const openCommandMenu = () => openMenu?.()

export function CommandMenu() {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [debounced, setDebounced] = useState('')
  const local = useLocal()

  useEffect(() => {
    openMenu = () => setOpen(true)
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      openMenu = null
      window.removeEventListener('keydown', onKey)
    }
  }, [])
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 150)
    return () => clearTimeout(t)
  }, [q])

  const results = useQuery({
    queryKey: ['quick-search', debounced],
    queryFn: () => quickSearch(debounced),
    enabled: open && debounced.length > 0 && !local,
    placeholderData: (prev) => prev,
  })

  function go(to: string) {
    setOpen(false)
    setQ('')
    navigate(to)
  }

  function askAssistant(text: string) {
    setOpen(false)
    setQ('')
    openAssistant(navigate)
    void ask(text)
  }

  const r = debounced ? results.data : undefined
  const pages = PAGES.filter(
    (p) =>
      (!local || LOCAL_PAGES.includes(p.to)) && (!p.needs || p.needs()) && matches(q, p.label, p.keywords),
  )
  const settings = SETTINGS.filter(
    (x) =>
      (!local || LOCAL_SETTINGS.includes(x.label)) &&
      (!x.desktop || isDesktop()) &&
      (!x.needs || x.needs()) &&
      matches(q, x.label, x.keywords),
  )

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] data-[state=open]:animate-overlay-in data-[state=closed]:animate-overlay-out" />
        <DialogPrimitive.Content
          className="panel fixed top-[12dvh] left-1/2 z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 overflow-hidden shadow-hard-lg outline-none data-[state=open]:animate-dialog-in data-[state=closed]:animate-dialog-out"
          aria-describedby={undefined}
        >
          <DialogPrimitive.Title className="sr-only">Search and go to</DialogPrimitive.Title>
          <Command shouldFilter={false} loop label="Search and go to">
            <div className="flex items-center gap-3 border-b-2 border-outline px-4">
              <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Command.Input
                value={q}
                onValueChange={setQ}
                placeholder={
                  local
                    ? 'Go to a page or a setting…'
                    : 'Search tracks, albums, labels, radio, mixes, settings…'
                }
                className="h-14 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
              />
              <kbd className="rounded border-2 border-outline px-1.5 font-mono text-[11px] text-muted-foreground">
                Esc
              </kbd>
            </div>
            <Command.List className="max-h-[60dvh] overflow-y-auto p-2">
              <Command.Empty className="p-4 text-center text-muted-foreground">
                {results.isFetching ? 'Searching…' : 'No results'}
              </Command.Empty>
              {r && r.tracks.length > 0 && (
                <Group heading="Tracks">
                  {r.tracks.map((t) => (
                    <Item
                      key={`t${t.id}`}
                      value={`track-${t.id}`}
                      icon={<Music />}
                      onSelect={() => go(`/tracks/${t.id}`)}
                    >
                      <span className="max-w-[65%] shrink-0 truncate font-medium">
                        {t.title ?? t.file_name}
                      </span>
                      <span className="min-w-0 truncate text-muted-foreground">{t.artist}</span>
                    </Item>
                  ))}
                </Group>
              )}
              {r && r.albums.length > 0 && (
                <Group heading="Albums">
                  {r.albums.map((a) => (
                    <Item
                      key={`a${a.id}`}
                      value={`album-${a.id}`}
                      icon={<Disc3 />}
                      onSelect={() => go(`/albums/${a.id}`)}
                    >
                      <span className="max-w-[65%] shrink-0 truncate font-medium">{a.title}</span>
                      <span className="min-w-0 truncate text-muted-foreground">{a.album_artist}</span>
                    </Item>
                  ))}
                </Group>
              )}
              {r && r.artists.length > 0 && (
                <Group heading="Artists">
                  {r.artists.map((a) => (
                    <Item
                      key={`r${a.id}`}
                      value={`artist-${a.id}`}
                      icon={<User />}
                      onSelect={() => go(`/artists/${a.id}`)}
                    >
                      <span className="truncate font-medium">{a.name}</span>
                    </Item>
                  ))}
                </Group>
              )}
              {r && (
                <>
                  <Hits
                    heading="Labels"
                    hits={r.labels}
                    icon={<Tag />}
                    to={(h) => `/labels/${encodeURIComponent(h.name)}`}
                    onGo={go}
                  />
                  <Hits
                    heading="Playlists"
                    hits={r.playlists}
                    icon={<ListMusic />}
                    to={(h) => `/playlists/${h.id}`}
                    onGo={go}
                  />
                  <Hits
                    heading="Radio"
                    hits={r.stations}
                    icon={<Radio />}
                    to={(h) => `/radio?q=${encodeURIComponent(h.name)}`}
                    onGo={go}
                  />
                  <Hits
                    heading="Mixes"
                    hits={r.mixes}
                    icon={<Headphones />}
                    to={(h) => `/mixes?view=saved&q=${encodeURIComponent(h.name)}`}
                    onGo={go}
                  />
                  <Hits
                    heading="Mixes Feed"
                    hits={r.feed}
                    icon={<Rss />}
                    to={(h) => `/mixes?view=feed&q=${encodeURIComponent(h.name)}`}
                    onGo={go}
                  />
                  <Hits
                    heading="New Releases"
                    hits={r.releases}
                    icon={<CalendarDays />}
                    to={(h) => `/new-releases?q=${encodeURIComponent(h.name)}`}
                    onGo={go}
                  />
                </>
              )}
              {pages.length > 0 && (
                <Group heading="Go To">
                  {pages.map((p) => (
                    <Item key={p.to} value={`page-${p.to}`} icon={<LayoutList />} onSelect={() => go(p.to)}>
                      <span className="truncate font-medium">{p.label}</span>
                    </Item>
                  ))}
                </Group>
              )}
              {q.trim() && settings.length > 0 && (
                <Group heading="Settings">
                  {settings.map((x) => (
                    <Item
                      key={x.label}
                      value={`settings-${x.label}`}
                      icon={<Settings />}
                      onSelect={() => go(`/settings#${settingsHash(x.label)}`)}
                    >
                      <span className="truncate font-medium">{x.label}</span>
                      <span className="truncate text-muted-foreground">Settings</span>
                    </Item>
                  ))}
                </Group>
              )}
              {q.trim() && !local && (
                <Group heading="Assistant">
                  <Item value="assistant-ask" icon={<Bot />} onSelect={() => askAssistant(q.trim())}>
                    <span className="truncate font-medium">Ask the assistant: “{q.trim()}”</span>
                  </Item>
                </Group>
              )}
            </Command.List>
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

type Hit = { id?: number | null; name: string; detail?: string | null }

/** One group of labels, playlists, stations, mixes or releases from the search. */
function Hits({
  heading,
  hits,
  icon,
  to,
  onGo,
}: {
  heading: string
  hits: Hit[] | undefined
  icon: ReactNode
  to: (h: Hit) => string
  onGo: (to: string) => void
}) {
  if (!hits?.length) return null
  return (
    <Group heading={heading}>
      {hits.map((h) => (
        <Item
          key={`${heading}${h.id ?? h.name}`}
          value={`${heading}-${h.id ?? h.name}`}
          icon={icon}
          onSelect={() => onGo(to(h))}
        >
          <span className="truncate font-medium">{h.name}</span>
          {h.detail && <span className="truncate text-muted-foreground">{h.detail}</span>}
        </Item>
      ))}
    </Group>
  )
}

function Group({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <Command.Group
      heading={heading}
      className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group-heading]]:uppercase"
    >
      {children}
    </Command.Group>
  )
}

function Item({
  value,
  icon,
  onSelect,
  children,
}: {
  value: string
  icon: ReactNode
  onSelect: () => void
  children: ReactNode
}) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className="flex h-10 cursor-default items-center gap-3 rounded-md px-2 data-[selected=true]:bg-primary data-[selected=true]:text-primary-foreground data-[selected=true]:[&_.text-muted-foreground]:text-primary-foreground/80 [&_svg]:size-4 [&_svg]:shrink-0"
    >
      {icon}
      <span className="flex min-w-0 flex-1 items-baseline gap-2">{children}</span>
    </Command.Item>
  )
}
