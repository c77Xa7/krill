import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PanelRightClose, PanelRightOpen, XIcon } from 'lucide-react'
import { useState, useSyncExternalStore, type FormEvent, type PointerEvent, useEffect } from 'react'
import { Link, type NavigateFunction } from 'react-router'

import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { editTags, getAlbum, getSettings, getTrack, type TrackDetail } from '@/features/library/api'
import { Cover } from '@/features/library/cover'
import { formatDuration } from '@/features/library/format'
import { AssistantPanel, usePending } from '@/features/assistant/assistant-panel'
import { EqualizerPanel } from '@/features/player/equalizer'
import { PlayAll } from '@/features/player/play-all'
import { writeTrackTags } from '@/features/plans/apply-toast'
import { planDialog } from '@/features/plans/store'
import { LyricsPanel } from '@/features/player/lyrics-panel'
import { QueuePanel } from '@/features/player/queue-panel'
import { TagEditorDialog } from '@/features/tags/tag-editor-dialog'
import { TagInput } from '@/features/tags/tag-input'
import { PersonalControls, diffTags } from '@/features/tags/track-page'
import { useLocal } from '@/lib/connection'
import { mayEdit } from '@/lib/profile'
import { focus } from '@/lib/selection'
import { createStoredValue } from '@/lib/store'

const panelStore = createStoredValue<{ width: number; collapsed: boolean }>('krill.panel', {
  width: 320,
  collapsed: false,
})
const MIN = 260
const MAX = 560
const TABS = ['Info', 'Queue', 'Lyrics', 'Assistant'] as const
type Tab = (typeof TABS)[number]

let currentTab: Tab = 'Info'
const tabListeners = new Set<() => void>()
const useTab = () =>
  useSyncExternalStore(
    (l) => {
      tabListeners.add(l)
      return () => tabListeners.delete(l)
    },
    () => currentTab,
  )
function setTab(t: Tab) {
  currentTab = t
  tabListeners.forEach((l) => l())
}

/** Show a tab of the context panel, opening the panel if it is collapsed. */
export function showPanelTab(t: Tab) {
  setTab(t)
  const p = panelStore.get()
  if (p.collapsed) panelStore.set({ ...p, collapsed: false })
}

/** Opens the assistant: the context panel's tab on wide screens, its own page elsewhere. */
export function openAssistant(navigate: NavigateFunction) {
  if (window.matchMedia('(min-width: 1280px)').matches) showPanelTab('Assistant')
  else navigate('/assistant')
}

let eqOpen = false
export const useEqualizerOpen = () =>
  useSyncExternalStore(
    (l) => {
      tabListeners.add(l)
      return () => tabListeners.delete(l)
    },
    () => eqOpen,
  )

/** Open or close the equalizer overlay on the context panel (DESIGN.md 2 and 4). */
export function setEqualizerOpen(open: boolean) {
  eqOpen = open
  tabListeners.forEach((l) => l())
  const p = panelStore.get()
  if (open && p.collapsed) panelStore.set({ ...p, collapsed: false })
}

export function usePanel() {
  const panel = panelStore.use()
  return useLocal() ? { ...panel, collapsed: true } : panel // nothing to show without a library
}

/** Shows and hides the context panel: always the last button of the page's own row (PageToolbar), so it
 * never moves. */
export function PanelButton() {
  const panel = panelStore.use()
  const label = panel.collapsed ? 'Show details panel' : 'Hide details panel'
  const Icon = panel.collapsed ? PanelRightOpen : PanelRightClose
  if (useLocal()) return null
  return (
    <Button
      size="icon-sm"
      aria-label={label}
      aria-expanded={!panel.collapsed}
      title={label}
      className="hidden xl:inline-flex"
      onClick={() => panelStore.set({ ...panel, collapsed: !panel.collapsed })}
    >
      <Icon aria-hidden="true" />
    </Button>
  )
}

const SLIDE_MS = 320 // panel-slide in index.css

/** Whether the panel is sliding open or shut right now, with the main panel giving way (AppShell).
 * Not on a page that loads with it open, nor while its edge is dragged. */
export function usePanelSlide() {
  const { collapsed } = usePanel()
  const [was, setWas] = useState(collapsed)
  const [sliding, setSliding] = useState(false)
  if (was !== collapsed) {
    setWas(collapsed)
    setSliding(true)
  }
  useEffect(() => {
    if (!sliding) return
    const t = setTimeout(() => setSliding(false), SLIDE_MS)
    return () => clearTimeout(t)
  }, [sliding, collapsed])
  return sliding
}

/** Right-hand context panel: collapsible, resizable by dragging its left edge. Its width is its own
 * and not its column's, so what is in it does not move while the column opens and closes. */
export function ContextPanel() {
  const panel = panelStore.use()
  const tab = useTab()
  const eq = useEqualizerOpen()
  const pending = usePending()
  const waiting = pending.data?.count ?? 0

  function startResize(e: PointerEvent<HTMLDivElement>) {
    const startX = e.clientX
    const startW = panel.width
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const move = (ev: globalThis.PointerEvent) =>
      panelStore.set({ ...panel, width: Math.max(MIN, Math.min(MAX, startW + startX - ev.clientX)) })
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }

  return (
    <aside
      aria-label="Details"
      inert={panel.collapsed}
      className="panel relative ml-3 hidden min-h-0 w-(--panel-w) flex-col xl:flex"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize details panel"
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        aria-valuenow={panel.width}
        tabIndex={0}
        onPointerDown={startResize}
        onKeyDown={(e) => {
          const step = e.key === 'ArrowLeft' ? 16 : e.key === 'ArrowRight' ? -16 : 0
          if (!step) return
          e.preventDefault()
          panelStore.set({ ...panel, width: Math.max(MIN, Math.min(MAX, panel.width + step)) })
        }}
        className="absolute top-3 bottom-3 -left-[9px] z-10 w-2 cursor-col-resize rounded-full hover:bg-primary focus-visible:bg-primary"
      />
      <div className="flex items-center gap-1 p-3 pb-0">
        <Segmented
          label="Details"
          tabs={{ controls: 'context-tabpanel' }}
          variant="accent"
          options={TABS.map((t) => ({
            value: t,
            label:
              t === 'Assistant' && waiting > 0 ? (
                <>
                  {t}
                  <span
                    className="inline-flex min-w-4 items-center justify-center rounded-full border-2 border-outline bg-warning px-1 text-[11px] font-bold text-warning-foreground"
                    aria-label={`${waiting} waiting for approval`}
                  >
                    {waiting}
                  </span>
                </>
              ) : (
                t
              ),
          }))}
          value={tab}
          onChange={setTab}
          className="-my-1 min-w-0 flex-1 overflow-x-auto py-1 [scrollbar-width:none]"
          itemClassName="px-2"
        />
      </div>
      <div
        key={tab}
        id="context-tabpanel"
        role="tabpanel"
        aria-label={tab}
        className="min-h-0 flex-1 animate-in overflow-y-auto p-4 blur-in-[4px] duration-200 fade-in-0"
      >
        {tab === 'Info' ? (
          <InfoTab />
        ) : tab === 'Queue' ? (
          <QueuePanel />
        ) : tab === 'Lyrics' ? (
          <LyricsPanel />
        ) : (
          <AssistantPanel />
        )}
      </div>
      {eq && (
        <section
          aria-labelledby="eq-title"
          className="absolute inset-0 z-20 flex flex-col overflow-y-auto rounded-[10px] bg-surface p-4"
          onKeyDown={(e) => e.key === 'Escape' && setEqualizerOpen(false)}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 id="eq-title" className="font-heading text-lg font-bold">
              Equalizer
            </h2>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Close equalizer"
              onClick={() => setEqualizerOpen(false)}
            >
              <XIcon aria-hidden="true" />
            </Button>
          </div>
          <EqualizerPanel />
        </section>
      )}
    </aside>
  )
}

function InfoTab() {
  const f = focus.use()
  return f?.kind === 'album' ? <AlbumInfo id={f.id} /> : <TrackInfo id={f?.id ?? null} />
}

function AlbumInfo({ id }: { id: number }) {
  const album = useQuery({ queryKey: ['album', id], queryFn: () => getAlbum(id) })
  if (album.isPending) return <p className="text-muted-foreground">Loading…</p>
  if (album.isError) return <p className="text-muted-foreground">{album.error.message}</p>
  const a = album.data
  const details: [string, string][] = [
    ['Album artist', a.album_artist],
    ['Year', a.year ? String(a.year) : '–'],
    ['Tracks', String(a.track_count)],
    ...(a.disc_count > 1 ? [['Discs', String(a.disc_count)] as [string, string]] : []),
    ['Length', formatDuration(a.duration)],
    ['Formats', [...new Set(a.tracks.map((t) => t.format.toUpperCase()))].join(', ') || '–'],
    ['Genres', [...new Set(a.tracks.flatMap((t) => t.genre ?? []))].join(', ') || '–'],
  ]
  return (
    <div className="flex flex-col gap-4">
      <Cover kind="album" id={a.has_art ? a.id : null} size={256} className="w-full shadow-hard" />
      <div className="min-w-0">
        <Link
          to={`/albums/${a.id}`}
          className="block truncate font-heading text-lg font-bold hover:underline"
        >
          {a.title}
        </Link>
        <p className="truncate text-muted-foreground">{a.album_artist}</p>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
        {details.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="button-row">
        <PlayAll tracks={a.tracks} label={`“${a.title}”`} />
        {mayEdit() && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => planDialog.open({ kind: 'album', albumIds: [a.id], label: `“${a.title}”` })}
          >
            Edit album tags
          </Button>
        )}
      </div>
    </div>
  )
}

function TrackInfo({ id }: { id: number | null }) {
  const track = useQuery({ queryKey: ['track', id], queryFn: () => getTrack(id ?? 0), enabled: id != null })
  const [editing, setEditing] = useState(false)
  if (id == null)
    return <p className="text-muted-foreground">Select an album or a track to see its details and tags.</p>
  if (track.isPending) return <p className="text-muted-foreground">Loading…</p>
  if (track.isError) return <p className="text-muted-foreground">{track.error.message}</p>
  const t = track.data
  const details: [string, string][] = [
    ['Format', [t.format.toUpperCase(), t.codec].filter(Boolean).join(' · ')],
    ['Bitrate', t.bitrate ? `${Math.round(t.bitrate / 1000)} kbps` : '–'],
    ['Sample rate', t.sample_rate ? `${t.sample_rate} Hz${t.bit_depth ? ` · ${t.bit_depth}-bit` : ''}` : '–'],
    ['Length', formatDuration(t.duration)],
    ['Size', `${(t.file_size / 1_048_576).toFixed(1)} MB`],
    ['Path', t.relative_path],
  ]
  return (
    <div className="flex flex-col gap-4">
      <Cover kind="track" id={t.has_art ? t.id : null} size={256} className="w-full shadow-hard" />
      <div className="min-w-0">
        <Link
          to={`/tracks/${t.id}`}
          className="block truncate font-heading text-lg font-bold hover:underline"
        >
          {t.title ?? t.file_name}
        </Link>
        <p className="truncate text-muted-foreground">{t.artist ?? 'Unknown artist'}</p>
      </div>
      <PersonalControls track={t} />
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
        {details.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 font-mono text-[12px] break-words">{v}</dd>
          </div>
        ))}
      </dl>
      <QuickEdit key={JSON.stringify(t.tags)} track={t} />
      <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
        Open full tag editor
      </Button>
      <TagEditorDialog trackId={editing ? t.id : null} onClose={() => setEditing(false)} />
    </div>
  )
}

const QUICK = [
  ['title', 'Title'],
  ['artist', 'Artist'],
  ['album', 'Album'],
  ['genre', 'Genre'],
  ['date', 'Date'],
] as const

/** The most-edited fields, saved through the same safe-writer job as the full editor. */
function QuickEdit({ track }: { track: TrackDetail }) {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const readOnly = settings.data?.read_only ?? true
  const initial = Object.fromEntries(QUICK.map(([k]) => [k, (track.tags[k] ?? []).join('; ')]))
  const [values, setValues] = useState(initial)
  const changes = diffTags(initial, values)
  const dirty = Object.keys(changes).length > 0
  const save = useMutation({
    mutationFn: () =>
      writeTrackTags(qc, `“${track.title ?? track.file_name}”`, () => editTags(track.id, changes)),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (dirty && !readOnly) save.mutate()
  }
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2" aria-label="Quick tag edit">
      <h3 className="font-bold">Tags</h3>
      {QUICK.map(([k, label]) => (
        <label key={k} className="flex flex-col gap-1 text-[13px] font-medium">
          {label}
          <TagInput
            size="sm"
            field={k}
            value={values[k]}
            onValue={(v) => setValues({ ...values, [k]: v })}
            disabled={readOnly}
          />
        </label>
      ))}
      {readOnly ? (
        <p className="text-[13px] text-muted-foreground">
          {mayEdit() ? 'Read-only mode is on' : 'Your profile may not change files'}, so tags cannot be saved.
        </p>
      ) : (
        <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save to file'}
        </Button>
      )}
    </form>
  )
}
