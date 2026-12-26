import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import { useLocation } from 'react-router'

import { usePlayer } from '@/features/player'
import { DownloadHost } from '@/features/downloads/download-host'
import { CastPicker } from '@/features/player/cast-picker'
import { MediaSession } from '@/features/player/media-session'
import { PlayerBar } from '@/features/player/player-bar'
import { current } from '@/features/player/queue'
import { useRadio } from '@/features/radio/radio-player'
import { useSharedMix } from '@/features/radio/shared-mix'
import { CopyOffer } from '@/features/local/copy-offer'
import { PlanDialogs } from '@/features/plans/plan-dialogs'
import { DesktopUpdateNotice } from '@/features/settings/desktop-section'
import { AddToPlaylistDialog } from '@/features/playlists/add-dialog'
import { PlaylistDialogs } from '@/features/playlists/playlist-dialogs'
import { CommandMenu } from '@/features/shell/command-menu'
import { ItemDialogs } from '@/features/shell/item-actions'
import { ShareHost } from '@/features/share/share-dialog'
import { FastScroll } from '@/features/shell/fast-scroll'
import { KeptPages } from '@/features/shell/kept-pages'
import { ContextPanel, usePanel, usePanelSlide } from '@/features/shell/context-panel'
import { MobileTopBar, PhoneBottom } from '@/features/shell/mobile-nav'
import { OfflineBanner } from '@/features/shell/offline-banner'
import { ReadOnlyBanner } from '@/features/shell/read-only-banner'
import { useThemeSync } from '@/features/shell/theme-sync'
import { BackgroundGrid } from '@/features/settings/background-grid'
import { isDesktop, isNative } from '@/lib/platform'
import { cn } from '@/lib/utils'

/** The app frame. Desktop: content panel, context panel and player bar. Phones (under lg,
 * DESIGN.md 3): sticky top rows, the page with no panel of its own scrolling the whole window
 * behind them, and a sticky bottom block with the mini player and the library tabs. `covered`: now
 * playing lies over the page (App.tsx), which waits as it was; `sheet`: it is still on screen. */
export function AppShell({ covered = false, sheet = false }: { covered?: boolean; sheet?: boolean }) {
  const { pathname } = useLocation()
  const panel = usePanel()
  const sliding = usePanelSlide()
  const queue = usePlayer().queue
  const radio = useRadio()
  const playing = !!current(queue)?.track || !!radio.station
  const ref = useRef<HTMLDivElement>(null)
  useThemeSync()
  useSharedMix()
  // Low windows scroll this whole frame: start each page at its top (KeptPages does the page itself).
  useLayoutEffect(() => {
    ref.current?.parentElement?.scrollTo?.({ top: 0 })
  }, [pathname])

  return (
    <div
      ref={ref}
      className="flex min-w-0 flex-1 flex-col lg:grid lg:min-h-0 lg:grid-rows-[minmax(0,1fr)_auto] lg:gap-3 lg:p-3"
    >
      <MobileTopBar covered={covered} />
      <div
        className={cn(
          'group/shell relative flex flex-1 flex-col lg:grid lg:min-h-0 lg:grid-cols-[minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]',
          // The second column holds the gap too, so shut it leaves nothing behind.
          panel.collapsed
            ? 'xl:grid-cols-[minmax(0,1fr)_0px]'
            : 'xl:grid-cols-[minmax(0,1fr)_calc(var(--panel-w)+0.75rem)]',
          sliding && 'panel-slide',
        )}
        style={
          {
            '--panel-w': `${panel.width}px`,
          } as CSSProperties
        }
      >
        {/* Content: a panel on desktop; on phones no panel, and room under it for the bottom block. */}
        <main
          inert={covered}
          className="grid-bg flex flex-1 flex-col pb-(--phone-bottom,0px) lg:panel lg:min-h-[420px] lg:overflow-hidden lg:pb-0"
        >
          <div className="max-lg:hidden">
            <OfflineBanner />
            <ReadOnlyBanner />
          </div>
          <KeptPages />
        </main>

        {(!panel.collapsed || sliding) && <ContextPanel />}
      </div>
      <div className="hidden lg:block">
        <PlayerBar />
      </div>
      <PhoneBottom player={playing} covered={covered} sheet={sheet} />
      {isNative() && <FastScroll />}
      <MediaSession />
      <BackgroundGrid />
      <DesktopUpdateNotice />
      {isDesktop() && <CastPicker />}
      <CommandMenu />
      <PlanDialogs />
      <AddToPlaylistDialog />
      <PlaylistDialogs />
      <ItemDialogs />
      <DownloadHost />
      <CopyOffer />
      <ShareHost /> {/* album share links (docs/share-links.md) */}
    </div>
  )
}
