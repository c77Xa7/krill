import { QueryCache, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { useCallback, useState, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation, type Location } from 'react-router'

import { Toaster } from '@/components/ui/sonner'
import { JobsPage } from '@/features/admin/jobs-page'
import { ApiError, authStatus } from '@/features/auth/api'
import { ConnectPage } from '@/features/auth/connect-page'
import { LoginPage } from '@/features/auth/login-page'
import { SetupPage } from '@/features/auth/setup-page'
import { AlbumPage } from '@/features/browse/album-page'
import { AlbumsPage } from '@/features/browse/albums-page'
import { ArtistPage, ArtistsPage } from '@/features/browse/artists-page'
import { LabelPage, LabelsPage } from '@/features/labels/labels-page'
import { FoldersPage } from '@/features/browse/folders-page'
import { DownloadsPage } from '@/features/downloads/downloads-page'
import { MusicBeeImportPage } from '@/features/imports/musicbee-page'
import { PlaylistPage } from '@/features/playlists/playlist-page'
import { PlaylistsPage } from '@/features/playlists/playlists-page'
import { AssistantPage } from '@/features/assistant/assistant-page'
import { NowPlayingPage } from '@/features/player/now-playing-page'
import { NowPlayingSheet } from '@/features/player/now-playing-sheet'
import { PlayHistoryPage } from '@/features/player/play-history-page'
import { HealthPage } from '@/features/plans/health-page'
import { TidyPage } from '@/features/tidy/tidy-page'
import { MixesPage } from '@/features/radio/mixes-page'
import { ReleasesPage } from '@/features/releases/releases-page'
import { RadioPage } from '@/features/radio/radio-page'
import { LibraryHome } from '@/features/settings/library-tabs'
import { SettingsPage } from '@/features/settings/settings-page'
import { AppShell } from '@/features/shell/app-shell'
import { AccessBanner } from '@/features/auth/access-login'
import { HttpBanner } from '@/features/shell/http-banner'
import { StyleGuidePage } from '@/features/styleguide/styleguide-page'
import { HistoryPage } from '@/features/tags/history-page'
import { TrackPage } from '@/features/tags/track-page'
import { TracksPage } from '@/features/tracks/tracks-page'
import { useItemTransition } from '@/lib/item-transition'
import { usePhoneLayout } from '@/lib/phone'
import { serverUrlStore, tokenStore } from '@/lib/connection'
import { onOtherProfile, onSignOut } from '@/lib/profile'

const queryClient = new QueryClient({
  // An expired or revoked token sends the user back to sign-in.
  queryCache: new QueryCache({
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) tokenStore.set(null)
    },
  }),
  // Always try: a phone that wrongly says it is offline would otherwise leave every page loading.
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, networkMode: 'always' },
    mutations: { networkMode: 'always' },
  },
})

// What the server told one profile is not for the next.
onSignOut(() => queryClient.clear())
onOtherProfile(() => queryClient.clear())

/** A job's toast opened from its bubble on a phone: under the status bar. */
const TOAST_TOP = 'calc(var(--safe-top) + var(--http-h, 0px) + 0.75rem)'

function RequireServer({ children }: { children: ReactNode }) {
  const serverUrl = serverUrlStore.use()
  return serverUrl ? children : <Navigate to="/connect" replace />
}

function RequireAuth({ children }: { children: ReactNode }) {
  const token = tokenStore.use()
  return token ? children : <Navigate to="/login" replace />
}

/** Setup only makes sense while the server has no owner; otherwise go to sign-in. */
function SetupGate() {
  const status = useQuery({ queryKey: ['auth-status'], queryFn: authStatus, staleTime: 0 })
  if (status.isPending) return null
  if (status.data && !status.data.setup_required) return <Navigate to="/login" replace />
  return <SetupPage />
}

/** The page now playing was opened from, which on phones stays under it (albums after a reload). */
function useUnder(location: Location): Location | string {
  const [under, setUnder] = useState<Location | string>('/albums')
  if (location.pathname !== '/now-playing' && location !== under) setUnder(location)
  return under
}

export function AppRoutes() {
  const location = useLocation()
  const under = useUnder(location)
  const token = tokenStore.use()
  const phone = usePhoneLayout() && !!token
  const covered = phone && location.pathname === '/now-playing'
  // Now playing stays on screen while it shrinks into the mini player.
  const [open, setOpen] = useState(covered)
  if (covered && !open) setOpen(true)
  const closed = useCallback(() => setOpen(false), [])
  const sheet = phone && open
  const shown = useItemTransition(covered ? under : location, sheet)
  return (
    <>
      <PageRoutes location={shown} covered={covered} sheet={sheet} />
      {sheet && <NowPlayingSheet open={covered} onClosed={closed} />}
    </>
  )
}

function PageRoutes({
  location,
  covered,
  sheet,
}: {
  location: Location | string
  covered: boolean
  sheet: boolean
}) {
  return (
    <Routes location={location}>
      <Route path="/connect" element={<ConnectPage />} />
      <Route
        path="/setup"
        element={
          <RequireServer>
            <SetupGate />
          </RequireServer>
        }
      />
      <Route
        path="/login"
        element={
          <RequireServer>
            <LoginPage />
          </RequireServer>
        }
      />
      <Route
        element={
          <RequireServer>
            <RequireAuth>
              <AppShell covered={covered} sheet={sheet} />
            </RequireAuth>
          </RequireServer>
        }
      >
        <Route index element={<LibraryHome />} />
        <Route path="tracks" element={<TracksPage />} />
        <Route path="now-playing" element={<NowPlayingPage />} />
        <Route path="assistant" element={<AssistantPage />} />
        <Route path="playlists" element={<PlaylistsPage />} />
        <Route path="playlists/:playlistId" element={<PlaylistPage />} />
        <Route path="albums" element={<AlbumsPage />} />
        <Route path="albums/:albumId" element={<AlbumPage />} />
        <Route path="artists" element={<ArtistsPage />} />
        <Route path="artists/:artistId" element={<ArtistPage />} />
        <Route path="labels" element={<LabelsPage />} />
        <Route path="labels/:label" element={<LabelPage />} />
        <Route path="folders" element={<FoldersPage />} />
        <Route path="radio" element={<RadioPage />} />
        <Route path="mixes" element={<MixesPage />} />
        <Route path="new-releases" element={<ReleasesPage />} />
        <Route path="tracks/:trackId" element={<TrackPage />} />
        <Route path="history" element={<HistoryPage />} />
        <Route path="play-history" element={<PlayHistoryPage />} />
        <Route path="import/musicbee" element={<MusicBeeImportPage />} />
        <Route path="health" element={<HealthPage />} />
        <Route path="tidy" element={<TidyPage />} />
        <Route path="jobs" element={<JobsPage />} />
        <Route path="downloads" element={<DownloadsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="styleguide" element={<StyleGuidePage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        {/* Phones scroll the document (the browser bar can collapse, sheets lock it) on the page colour,
            a step darker than the bars; desktop scrolls panels on the backdrop. */}
        <div className="grid-page flex min-h-[calc(100dvh-var(--safe-top))] flex-col max-lg:bg-page lg:h-[calc(100dvh-var(--safe-top))] lg:overflow-x-hidden lg:overflow-y-auto">
          <HttpBanner />
          <AccessBanner />
          <AppRoutes />
        </div>
      </BrowserRouter>
      {/* Above the player bar (and the phone tab bar), so toasts never cover its controls. */}
      <Toaster
        position="bottom-center"
        offset={{ bottom: 104, top: TOAST_TOP }}
        mobileOffset={{ bottom: 'calc(var(--phone-bottom, 0px) + 1rem)', top: TOAST_TOP }}
      />
    </QueryClientProvider>
  )
}
