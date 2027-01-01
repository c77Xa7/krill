import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUp, Coffee, Folder, FolderPlus, Info, Pencil, RefreshCw, Trash2, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Fold } from '@/components/ui/fold'
import { Select } from '@/components/ui/select'
import { Link } from 'react-router'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  addRoot,
  cancelJob,
  getJob,
  getLoudness,
  getSettings,
  getStorageModes,
  migratePersonal,
  putStorageModes,
  waitForJob,
  listMountFolders,
  listRoots,
  listScanErrors,
  listScanRuns,
  putSettings,
  removeRoot,
  renameRoot,
  startScan,
  type PersonalField,
  type Root,
  type ScanRun,
  type StorageMode,
} from '@/features/library/api'
import { PageHeader } from '@/features/browse/parts'
import { plural } from '@/features/library/format'
import { AssistantSection } from '@/features/assistant/settings-section'
import { FindPicturesButton, FindArtworkButton } from '@/features/pictures/picture'
import { PlaybackSection, ScrobbleSection } from '@/features/player/settings-sections'
import {
  AnimationsSection,
  AppearanceSection,
  NotificationsSection,
} from '@/features/settings/appearance-section'
import { AppsSection } from '@/features/settings/apps-section'
import { CarSection } from '@/features/settings/car-section'
import { BackupSection } from '@/features/settings/backup-section'
import { DesktopSection } from '@/features/settings/desktop-section'
import { SoundCloudSection } from '@/features/radio/soundcloud-settings'
import { StaticImportSection } from '@/features/radio/static-import-section'
import { VocabSection } from '@/features/radio/vocab-section'
import { FlagsSection } from '@/features/settings/flags-section'
import { SubsonicSection } from '@/features/subsonic/settings-section'
import { TranscodeSection } from '@/features/transcode/settings-section'
import { RequiredTags } from '@/features/settings/required-tags'
import { Section, SettingsGroup, SettingsLink, SettingsLinks } from '@/features/settings/section'
import { AutoConvertSection } from '@/features/settings/auto-convert-section'
import { RemoveTagsSection } from '@/features/settings/remove-tags-section'
import { FolderCleanupSection } from '@/features/settings/folder-cleanup-section'
import { LibraryTabsSection } from '@/features/settings/library-tabs'
import { ProfilesSection, SignInSection } from '@/features/settings/profiles-section'
import { RequestSection } from '@/features/settings/request-section'
import { UpdatesSection } from '@/features/settings/updates-section'
import { VersionsSection } from '@/features/settings/versions-section'
import { ShareSection } from '@/features/share/settings-section'
import { desktopSystem, isAppShell, isDesktop, isNative } from '@/lib/platform'
import { useLocal } from '@/lib/connection'
import { useIsOwner, useMayEdit } from '@/lib/profile'

const INTERVALS = [
  { value: 0, label: 'Off' },
  { value: 5, label: 'Every 5 minutes' },
  { value: 15, label: 'Every 15 minutes' },
  { value: 30, label: 'Every 30 minutes' },
  { value: 60, label: 'Every hour' },
  { value: 360, label: 'Every 6 hours' },
  { value: 1440, label: 'Once a day' },
]

const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : 'Never')

export function SettingsPage() {
  const owner = useIsOwner()
  const edits = useMayEdit()
  const local = useLocal()
  return (
    <>
      <PageHeader title="Settings" />
      {/* Every row as tall as the tallest card (auto-rows-fr needs a grid of auto height). Room at the foot,
          so a message on screen does not lie over the last lines. */}
      <div className="min-h-0 flex-1 overflow-y-auto p-6 pb-32">
        <div data-tiles="" className="grid auto-rows-fr gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <SettingsGroup
            title="Appearance"
            description="How Krill looks, and which library tabs it shows."
            sections={['Theme', 'Animations', 'Notifications', 'Library Tabs']}
          >
            <AppearanceSection />
            <AnimationsSection />
            <NotificationsSection />
            <LibraryTabsSection />
          </SettingsGroup>
          {local ? (
            <>
              <SettingsLink
                title="Connect a Server"
                to="/connect"
                description="With a Krill server you also get your own music, on every device. Your stations and mixes can come along."
              />
              <SettingsGroup
                title="Import from STATIC"
                description="Coming from the STATIC radio app? Bring your stations and mixes along."
                sections={['Import from STATIC']}
              >
                <StaticImportSection />
              </SettingsGroup>
              {isNative() && (
                <SettingsGroup
                  title="Android Auto"
                  description="Your stations and mixes in the car."
                  sections={['Android Auto']}
                >
                  <CarSection />
                </SettingsGroup>
              )}
            </>
          ) : (
            <>
              <SettingsGroup
                title="Profiles and Sign-In"
                description="Who uses this server, and how you sign in: password, PIN, biometrics or not at all."
                sections={['Your Sign-In', ...(owner ? ['Profiles'] : [])]}
              >
                <SignInSection />
                <ProfilesSection />
              </SettingsGroup>
              {owner && (
                <>
                  <SettingsGroup
                    title="Library"
                    description="The folders Krill reads, when it scans them, the genre, mood and style lists, pictures, lyrics, and imports."
                    sections={[
                      'Library Folders',
                      'Scanning',
                      'Genres, Moods and Styles',
                      'Issue Flags',
                      'Pictures',
                      'Lyrics and Artists',
                      'Import from MusicBee',
                      'Import from STATIC',
                    ]}
                  >
                    <RootsSection />
                    <ScanSection />
                    <VocabSection />
                    <FlagsSection />
                    <PicturesSection />
                    <OnlineSection />
                    <ImportSection />
                    <StaticImportSection />
                  </SettingsGroup>
                  <SettingsGroup
                    title="File Management"
                    description="Whether Krill may change files, how it organises and converts them, and where ratings and play statistics are kept."
                    sections={[
                      'Changing Files',
                      'Organising and Suggestions',
                      'Cleaning Up Folders',
                      'Removing Tags',
                      'Converting New Files',
                      'Ratings and Play Statistics',
                    ]}
                  >
                    <FilesSection />
                    <OrganiseSection />
                    <FolderCleanupSection />
                    <RemoveTagsSection />
                    <AutoConvertSection />
                    <PersonalSection />
                  </SettingsGroup>
                </>
              )}
              <SettingsGroup
                title="Playback and Streaming"
                description="Playback, transcoding for slow connections, and scrobbling what you play."
                sections={['Playback', ...(isNative() ? ['Android Auto'] : []), 'Transcoding', 'Scrobbling']}
              >
                <PlaybackSection />
                <CarSection />
                <TranscodeSection />
                <ScrobbleSection />
              </SettingsGroup>
              <SettingsGroup
                title="Apps and Services"
                description="The assistant, Subsonic apps, SoundCloud for the Mixes feed, and Krill’s own apps and devices."
                sections={[
                  'Assistant',
                  'Subsonic apps',
                  'SoundCloud',
                  'Apps and devices',
                  ...(isDesktop() ? [`${desktopSystem()} App`] : []),
                  ...(owner ? ['Shared Links'] : []),
                ]}
              >
                <AssistantSection />
                <SubsonicSection />
                <SoundCloudSection />
                <AppsSection />
                <DesktopSection />
                {owner && <ShareSection /> /* album share links (docs/share-links.md) */}
              </SettingsGroup>
              {isNative() && (
                <SettingsLink
                  title="Downloads"
                  to="/downloads"
                  description="The music on this phone: what is downloaded, how much room it takes, and Wi-Fi only."
                />
              )}
              {!owner && edits && (
                <SettingsLink
                  title="History"
                  to="/history"
                  description="Every change you made to music files, with undo, and changes waiting for your review."
                />
              )}
              {owner && (
                <SettingsGroup
                  title="Backups and Logs"
                  description="Database backups, background jobs and their logs, and the history of every change."
                  sections={['Backups']}
                >
                  <BackupSection />
                  <SettingsLinks>
                    <SettingsLink title="Jobs" to="/jobs" />
                    <SettingsLink title="History" to="/history" />
                  </SettingsLinks>
                </SettingsGroup>
              )}
            </>
          )}
        </div>
        <div className="mt-6 grid w-fit gap-3">
          <SettingsGroup title="Version History" sections={[...(isAppShell() ? ['Updates'] : []), 'Changes']}>
            <UpdatesSection />
            <VersionsSection />
          </SettingsGroup>
          <SettingsGroup title="Feature Requests" sections={['Suggest a Feature']}>
            <RequestSection />
          </SettingsGroup>
          {/* Google Play limits links to payments outside it (decision 221). */}
          {!isNative() && (
            <Button variant="outline" asChild>
              <a href="https://ko-fi.com/krillfm" target="_blank" rel="noreferrer">
                <Coffee aria-hidden="true" /> Donate on Ko-fi
              </a>
            </Button>
          )}
        </div>
        {/* AGPL section 13: whoever uses a Krill over the network is offered its source. */}
        <p className="mt-6 text-sm text-muted-foreground">
          Krill’s server and web app are open source, under the AGPL-3.0 licence.{' '}
          <a
            href="https://github.com/c77Xa7/krill"
            target="_blank"
            rel="noreferrer"
            className="font-semibold underline"
          >
            Get the source code
          </a>{' '}
          ·{' '}
          <a
            href="https://krillfm.cc/privacy"
            target="_blank"
            rel="noreferrer"
            className="font-semibold underline"
          >
            Privacy policy
          </a>
        </p>
      </div>
    </>
  )
}

// --- Library folders --------------------------------------------------------------------

function RootsSection() {
  const qc = useQueryClient()
  const roots = useQuery({ queryKey: ['roots'], queryFn: listRoots })
  const [picking, setPicking] = useState(false)
  return (
    <Section
      title="Library Folders"
      description="Folders inside the music folder mounted into Krill. Krill reads them and never changes your files."
    >
      {roots.isError && <p className="text-destructive">{roots.error.message}</p>}
      {roots.data?.length === 0 && <p className="text-muted-foreground">No folders yet.</p>}
      <ul className="flex flex-col gap-2">
        {roots.data?.map((r) => (
          <RootRow key={r.id} root={r} onChanged={() => qc.invalidateQueries({ queryKey: ['roots'] })} />
        ))}
      </ul>
      <div>
        <Button variant="outline" onClick={() => setPicking(true)}>
          <FolderPlus aria-hidden="true" /> Add folder
        </Button>
      </div>
      <FolderPicker
        open={picking}
        onOpenChange={setPicking}
        onAdded={() => qc.invalidateQueries({ queryKey: ['roots'] })}
      />
    </Section>
  )
}

function RootRow({ root, onChanged }: { root: Root; onChanged: () => void }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(root.name)
  const [confirming, setConfirming] = useState(false)
  const qc = useQueryClient()
  const rename = useMutation({
    mutationFn: () => renameRoot(root.id, name),
    onSuccess: () => {
      setEditing(false)
      onChanged()
    },
    onError: (e) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: () => removeRoot(root.id),
    onSuccess: () => {
      setConfirming(false)
      onChanged()
      void qc.invalidateQueries({ queryKey: ['albums'] })
      toast.success(`Removed “${root.name}” from the library. No files were touched.`)
    },
    onError: (e) => toast.error(e.message),
  })

  function onRename(e: FormEvent) {
    e.preventDefault()
    rename.mutate()
  }

  return (
    <li className="flex flex-wrap items-center gap-3 rounded-lg border-2 border-outline bg-surface-raised p-3">
      <Folder className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {editing ? (
        <form onSubmit={onRename} className="flex min-w-0 flex-1 items-center gap-2">
          <Input
            size="sm"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label="Folder name"
            maxLength={128}
            autoFocus
          />
          <Button size="sm" type="submit" disabled={rename.isPending}>
            Save
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            type="button"
            aria-label="Cancel"
            onClick={() => setEditing(false)}
          >
            <X aria-hidden="true" />
          </Button>
        </form>
      ) : (
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{root.name}</p>
          <p className="truncate font-mono text-[12px] text-muted-foreground">
            {root.label} · {plural(root.track_count, 'track')} · last scan {when(root.last_scan_at)}
          </p>
        </div>
      )}
      {!editing && (
        <div className="flex gap-1">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Rename ${root.name}`}
            onClick={() => setEditing(true)}
          >
            <Pencil aria-hidden="true" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Remove ${root.name}`}
            onClick={() => setConfirming(true)}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </div>
      )}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogTitle>Remove “{root.name}”?</DialogTitle>
          <DialogDescription>
            Its tracks leave Krill’s library. The files on disk are not touched, and adding the folder again
            brings them back.
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline">Keep it</Button>
            </DialogClose>
            <Button variant="destructive" onClick={() => remove.mutate()} disabled={remove.isPending}>
              Remove folder
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </li>
  )
}

function FolderPicker({
  open,
  onOpenChange,
  onAdded,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdded: () => void
}) {
  const [folderId, setFolderId] = useState<string | undefined>()
  const [name, setName] = useState('')
  const listing = useQuery({
    queryKey: ['mount-folders', folderId ?? null],
    queryFn: () => listMountFolders(folderId),
    enabled: open,
  })
  const add = useMutation({
    mutationFn: () => {
      if (!listing.data) throw new Error('Pick a folder first.')
      return addRoot(listing.data.folder_id, name.trim() || undefined)
    },
    onSuccess: (root) => {
      toast.success(`Added “${root.name}”. Run a scan to read it.`)
      onAdded()
      onOpenChange(false)
      setFolderId(undefined)
      setName('')
    },
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o)
        if (!o) add.reset()
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogTitle>Add a Library Folder</DialogTitle>
        <DialogDescription>Open the folder that holds your music, then add it.</DialogDescription>
        <p className="truncate rounded-lg border-2 border-outline bg-surface-raised px-3 py-2 font-mono text-[13px]">
          {listing.data?.label ?? '…'}
        </p>
        <ul className="-mx-2 min-h-40 flex-1 overflow-y-auto" aria-label="Folders">
          {listing.data?.parent_id && (
            <li>
              <button
                type="button"
                onClick={() => {
                  add.reset()
                  setFolderId(listing.data?.parent_id ?? undefined)
                }}
                className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <ArrowUp className="size-4" aria-hidden="true" /> Up one level
              </button>
            </li>
          )}
          {listing.data?.children.map((c) => (
            <li key={c.folder_id}>
              <button
                type="button"
                onClick={() => {
                  add.reset()
                  setFolderId(c.folder_id)
                }}
                className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left font-medium hover:bg-accent"
              >
                <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="truncate">{c.name}</span>
              </button>
            </li>
          ))}
          {listing.data?.children.length === 0 && (
            <li className="px-2 py-2 text-muted-foreground">No folders inside this one.</li>
          )}
          {listing.isError && <li className="px-2 py-2 text-destructive">{listing.error.message}</li>}
        </ul>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Name (optional)
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={128}
            placeholder={listing.data?.label.split('/').at(-1) || 'Music'}
          />
        </label>
        {add.isError && (
          <p role="alert" className="text-sm text-destructive">
            {add.error.message}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button onClick={() => add.mutate()} disabled={!listing.data || add.isPending}>
            Add this folder
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// --- Scanning ------------------------------------------------------------------------

function ScanSection() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const runs = useQuery({ queryKey: ['scan-runs'], queryFn: listScanRuns, refetchInterval: 5000 })
  const [jobId, setJobId] = useState<number | null>(null)
  const activeJobId = jobId ?? runs.data?.find((r) => r.status === 'running')?.job_id ?? null
  const job = useQuery({
    queryKey: ['job', activeJobId],
    queryFn: () => getJob(activeJobId ?? 0),
    enabled: activeJobId !== null,
    refetchInterval: (q) =>
      q.state.data && !['queued', 'running'].includes(q.state.data.status) ? false : 1000,
  })
  const busy = job.data && ['queued', 'running'].includes(job.data.status)
  const finished = job.data?.status === 'done'
  useEffect(() => {
    // A finished scan changes counts everywhere: refresh what depends on the index.
    if (!finished) return
    for (const key of ['roots', 'scan-runs', 'albums', 'artists', 'folder']) {
      void qc.invalidateQueries({ queryKey: [key] })
    }
  }, [finished, qc])

  const save = useMutation({
    mutationFn: putSettings,
    onSuccess: (s) => {
      qc.setQueryData(['library-settings'], s)
      toast.success('Saved')
    },
    onError: (e) => toast.error(e.message),
  })
  const scan = useMutation({
    mutationFn: startScan,
    onSuccess: (j) => {
      setJobId(j.id)
      void qc.invalidateQueries({ queryKey: ['scan-runs'] })
    },
    onError: (e) => toast.error(e.message),
  })
  const cancel = useMutation({
    mutationFn: () => cancelJob(activeJobId ?? 0),
    onSuccess: () => void job.refetch(),
    onError: (e) => toast.error(e.message),
  })

  const progress = job.data?.progress as { done?: number; total?: number; root?: string } | null | undefined
  const pct = progress?.total ? Math.round(((progress.done ?? 0) / progress.total) * 100) : null

  return (
    <Section
      title="Scanning"
      description="Krill checks your folders on a schedule and reads only files that changed. A full rescan reads every file again."
    >
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => scan.mutate(false)} disabled={scan.isPending || !!busy}>
          <RefreshCw aria-hidden="true" /> Rescan now
        </Button>
        <Button variant="outline" onClick={() => scan.mutate(true)} disabled={scan.isPending || !!busy}>
          Full rescan
        </Button>
      </div>

      {job.data && (
        <div
          className="flex flex-col gap-2 rounded-lg border-2 border-outline bg-surface-raised p-4"
          aria-live="polite"
        >
          <div className="flex items-center justify-between gap-3">
            <p className="font-semibold">
              {job.data.status === 'queued' && 'Scan queued…'}
              {job.data.status === 'running' &&
                (progress?.total
                  ? `Reading ${progress.root ?? ''}: ${progress.done} of ${progress.total} files`
                  : 'Scanning…')}
              {job.data.status === 'done' && 'Scan finished'}
              {job.data.status === 'cancelled' &&
                'Scan cancelled. The next scan carries on from where it stopped.'}
              {job.data.status === 'failed' && 'Scan failed'}
            </p>
            {busy && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => cancel.mutate()}
                disabled={cancel.isPending || job.data.cancel_requested}
              >
                {job.data.cancel_requested ? 'Stopping…' : 'Cancel'}
              </Button>
            )}
          </div>
          {busy && (
            <div
              role="progressbar"
              aria-label="Scan progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct ?? undefined}
              className="h-3 overflow-hidden rounded-full border-2 border-outline bg-surface"
            >
              <div className="h-full bg-primary transition-[width]" style={{ width: `${pct ?? 5}%` }} />
            </div>
          )}
          {job.data.error && (
            <p className="font-mono text-[12px] text-destructive">
              {job.data.error.trim().split('\n').at(-1)}
            </p>
          )}
        </div>
      )}

      {settings.data && (
        <div className="flex flex-col gap-3">
          <label className="flex flex-wrap items-center gap-3 text-sm font-medium">
            Scheduled scan
            <Select
              value={settings.data.scan_interval_minutes}
              onChange={(e) => save.mutate({ scan_interval_minutes: Number(e.target.value) })}
            >
              {INTERVALS.map((i) => (
                <option key={i.value} value={i.value}>
                  {i.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={settings.data.watcher_enabled}
              onChange={(e) => save.mutate({ watcher_enabled: e.target.checked })}
              className="mt-0.5 size-4 accent-[var(--krill-accent)]"
            />
            <span>
              <span className="font-medium">Watch folders for changes</span>
              <span className="block text-muted-foreground">
                Picks up changes sooner, but often misses edits made on the Windows side of a network share.
                The scheduled scan still catches those.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={settings.data.measure_loudness}
              onChange={(e) => save.mutate({ measure_loudness: e.target.checked })}
              className="mt-0.5 size-4 accent-[var(--krill-accent)]"
            />
            <span>
              <span className="font-medium">Measure loudness</span>
              <span className="block text-muted-foreground">
                For tracks without ReplayGain tags, so that volume levelling works on them too. Your files are
                not changed. It plays each track through once in the background, which takes hours for a big
                library.
              </span>
              {settings.data.measure_loudness && <LoudnessProgress />}
            </span>
          </label>
        </div>
      )}

      <RecentScans runs={runs.data ?? []} />
    </Section>
  )
}

function LoudnessProgress() {
  const { data } = useQuery({
    queryKey: ['loudness'],
    queryFn: getLoudness,
    refetchInterval: (q) => (q.state.data?.left === 0 ? false : 10_000),
  })
  if (!data) return null
  const done = data.untagged - data.left
  return (
    <span className="mt-1 block font-medium">
      {data.left
        ? `${done.toLocaleString()} of ${plural(data.untagged, 'track')} measured.`
        : data.untagged
          ? `All ${plural(data.untagged, 'track')} without tags measured.`
          : 'Every track has ReplayGain tags.'}
    </span>
  )
}

function RecentScans({ runs }: { runs: ScanRun[] }) {
  const [errorsFor, setErrorsFor] = useState<ScanRun | null>(null)
  if (runs.length === 0) return null
  return (
    <Fold title="Recent scans" count={runs.length}>
      {/* Scrolls sideways on phones, so it takes keyboard focus. */}
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Recent scans">
        <table className="w-full min-w-[560px] border-collapse text-sm">
          <thead>
            <tr className="border-b-2 border-outline text-left text-[13px] text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">
                Started
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                Type
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                Result
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                New
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Changed
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Gone
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Errors
              </th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {runs.map((r) => (
              <tr key={r.id} className="border-b border-outline/20 align-top">
                <td className="py-2 pr-3">{when(r.started_at ?? r.created_at)}</td>
                <td className="py-2 pr-3 capitalize">
                  {r.kind} · {r.trigger}
                </td>
                <td className="py-2 pr-3">
                  <span className="capitalize">{r.status}</span>
                  {r.message && (
                    <span className="block max-w-[40ch] text-[13px] text-muted-foreground">{r.message}</span>
                  )}
                </td>
                <td className="py-2 pr-3 text-right">{r.added}</td>
                <td className="py-2 pr-3 text-right">{r.changed}</td>
                <td className="py-2 pr-3 text-right">{r.removed}</td>
                <td className="py-2 text-right">
                  {r.error_count > 0 ? (
                    <button type="button" className="font-semibold underline" onClick={() => setErrorsFor(r)}>
                      {r.error_count}
                    </button>
                  ) : (
                    0
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <ScanErrorsDialog run={errorsFor} onClose={() => setErrorsFor(null)} />
      </div>
    </Fold>
  )
}

function ScanErrorsDialog({ run, onClose }: { run: ScanRun | null; onClose: () => void }) {
  const errors = useInfiniteQuery({
    queryKey: ['scan-errors', run?.id],
    queryFn: ({ pageParam }) => listScanErrors(run?.id ?? 0, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: run !== null,
  })
  const items = errors.data?.pages.flatMap((p) => p.items) ?? []
  return (
    <Dialog open={run !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogTitle>Files Krill Couldn’t Read</DialogTitle>
        <DialogDescription>These files were skipped. Nothing was changed.</DialogDescription>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {items.map((e) => (
            <li key={e.id} className="border-b border-outline/20 py-2">
              <p className="font-mono text-[13px] break-all">{e.relative_path ?? '(folder)'}</p>
              <p className="text-[13px] text-muted-foreground">{e.error}</p>
            </li>
          ))}
        </ul>
        {errors.hasNextPage && (
          <Button variant="outline" onClick={() => errors.fetchNextPage()}>
            Load more
          </Button>
        )}
      </DialogContent>
    </Dialog>
  )
}

// --- File writing and personal metadata (M2) ----------------------------------------------

function FilesSection() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const save = useMutation({
    mutationFn: putSettings,
    onSuccess: (s, sent) => {
      qc.setQueryData(['library-settings'], s)
      if ('bypass_trash' in sent)
        toast.success(
          s.bypass_trash ? 'Deleted files now skip Krill’s trash' : 'Deleted files go to Krill’s trash',
        )
      else
        toast.success(
          s.read_only ? 'Read-only mode is on' : 'Read-only mode is off: Krill can now change files',
        )
    },
    onError: (e) => toast.error(e.message),
  })
  return (
    <Section
      title="Changing Files"
      description="Tag edits, ratings stored in files, and undo all change your music files. Krill writes safely: it checks every write and keeps a history you can undo. Back up your library before turning read-only mode off."
    >
      {settings.data && (
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={settings.data.read_only ?? true}
            onChange={(e) => save.mutate({ read_only: e.target.checked })}
            disabled={save.isPending}
            className="mt-0.5 size-4 accent-[var(--krill-accent)]"
          />
          <span>
            <span className="font-medium">Read-only mode</span>
            <span className="block text-muted-foreground">
              While on, Krill never changes a music file. Ratings set to “Both” are kept in Krill and written
              to files after you turn this off and run a full rescan.
            </span>
          </span>
        </label>
      )}
      {settings.data && (
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={settings.data.bypass_trash ?? false}
            onChange={(e) => {
              const on = e.target.checked
              if (
                on &&
                !confirm(
                  'Bypass Krill’s trash? Deleted files will be gone for good: undo cannot bring them back.',
                )
              )
                return
              save.mutate({ bypass_trash: on })
            }}
            disabled={save.isPending}
            className="mt-0.5 size-4 accent-[var(--krill-accent)]"
          />
          <span>
            <span className="font-medium">Bypass Krill’s trash when deleting</span>
            <span className="block text-muted-foreground">
              Deleted files are removed for good instead of going to Krill’s trash folder.{' '}
              <strong className="font-semibold text-destructive">Undo cannot bring them back.</strong>
            </span>
          </span>
        </label>
      )}
    </Section>
  )
}

function PicturesSection() {
  return (
    <Section
      title="Pictures"
      description="Krill looks online for a picture of every artist and label, and a cover for every album, that has none. Pictures you chose yourself stay as they are. Covers go into your music files, so you review them before anything is changed."
    >
      <div className="flex flex-wrap gap-3">
        <FindPicturesButton kind="artist" />
        <FindPicturesButton kind="label" />
        <FindArtworkButton />
      </div>
    </Section>
  )
}

function OnlineSection() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const save = useMutation({
    mutationFn: putSettings,
    onSuccess: (s) => {
      qc.setQueryData(['library-settings'], s)
      void qc.invalidateQueries({ queryKey: ['lyrics'] })
      void qc.invalidateQueries({ queryKey: ['artist'] })
    },
    onError: (e) => toast.error(e.message),
  })
  if (!settings.data) return null
  return (
    <Section
      title="Lyrics and Artists"
      description="Looked up online when you open them, and kept on your server. Your music files are not changed."
    >
      <div className="flex max-w-xl flex-col gap-4">
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={settings.data.online_lyrics}
            onChange={(e) => save.mutate({ online_lyrics: e.target.checked })}
            className="mt-0.5 size-4 accent-[var(--krill-accent)]"
          />
          <span>
            <span className="font-medium">Find lyrics online</span>
            <span className="block text-muted-foreground">
              For tracks without lyrics of their own. LRCLIB gets the title, artist and length of the track.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={settings.data.online_artists}
            onChange={(e) => save.mutate({ online_artists: e.target.checked })}
            className="mt-0.5 size-4 accent-[var(--krill-accent)]"
          />
          <span>
            <span className="font-medium">Biographies and similar artists</span>
            <span className="block text-muted-foreground">
              On an artist’s page, from Wikipedia and Deezer. They and Wikidata get the artist’s name.
            </span>
          </span>
        </label>
      </div>
    </Section>
  )
}

// --- Imports (M5) ---------------------------------------------------------------------------

function ImportSection() {
  return (
    <Section
      title="Import from MusicBee"
      description="Bring in ratings, play counts, dates added and playlists from MusicBee’s library file. You review every change before it is made."
    >
      <div>
        <Button asChild variant="outline">
          <Link to="/import/musicbee">Start a MusicBee import</Link>
        </Button>
      </div>
    </Section>
  )
}

// --- Organiser, MusicBrainz and health (M4) ------------------------------------------------

function OrganiseSection() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const [draft, setDraft] = useState<{
    pattern: string
    maxLen: string
    contact: string
  } | null>(null)
  const s = settings.data
  const form = draft ?? {
    pattern: s?.organiser_pattern ?? '',
    maxLen: String(s?.organiser_max_path_length ?? 200),
    contact: s?.musicbrainz_contact ?? '',
  }
  const save = useMutation({
    mutationFn: putSettings,
    onSuccess: (next) => {
      qc.setQueryData(['library-settings'], next)
      toast.success('Saved')
    },
    onError: (e) => toast.error(e.message),
  })
  if (!s) return null
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!s) return
    // Only Save clears what was typed: a tick box here saves at once and leaves it.
    save.mutate(
      {
        organiser_pattern: form.pattern.trim(),
        organiser_max_path_length: Number(form.maxLen) || 0,
        musicbrainz_contact: form.contact.trim(),
      },
      { onSuccess: () => setDraft(null) },
    )
  }
  const set = (patch: Partial<typeof form>) => setDraft({ ...form, ...patch })
  return (
    <Section
      title="Organising and Suggestions"
      description="Defaults for the file organiser, tag suggestions and health checks. Every change they suggest is a plan you review first, except automatic organising, which you turn on here."
    >
      <form onSubmit={onSubmit} className="flex max-w-2xl flex-col gap-4">
        <label className="flex flex-col gap-1 text-[13px] font-medium">
          <span className="flex items-center gap-1">
            Organiser pattern
            <FieldNamesButton />
          </span>
          <Input
            value={form.pattern}
            onChange={(e) => set({ pattern: e.target.value })}
            className="font-mono"
            spellCheck={false}
          />
        </label>
        <label className="flex flex-col gap-1 text-[13px] font-medium">
          Longest path inside a library folder (characters, 0 for no limit)
          <Input
            type="number"
            min={0}
            max={1000}
            value={form.maxLen}
            onChange={(e) => set({ maxLen: e.target.value })}
            className="w-32"
          />
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={s.organiser_auto_on_new ?? false}
            onChange={(e) => save.mutate({ organiser_auto_on_new: e.target.checked })}
            disabled={save.isPending}
            className="mt-0.5 size-4 accent-[var(--krill-accent)]"
          />
          <span>
            <span className="font-medium">Organise new files automatically</span>
            <span className="block text-muted-foreground">
              When a scan finds new tracks, or tracks whose tags another program changed, move them into place
              by the pattern above at once (not on a library folder’s first scan). Tracks without an album or
              artist stay where they are; a track without a title keeps its file name. Every move is logged
              and can be undone from Changes.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={s.organiser_auto_cleanup ?? false}
            onChange={(e) => save.mutate({ organiser_auto_cleanup: e.target.checked })}
            disabled={save.isPending || !s.organiser_auto_on_new}
            className="mt-0.5 size-4 accent-[var(--krill-accent)]"
          />
          <span>
            <span className="font-medium">Delete the folder they came from</span>
            <span className="block text-muted-foreground">
              After organising new files, remove their old folder once no audio is left in it. Leftover files
              (images, .nfo, .cue, .log and the like) go to Krill’s trash folder on the server, not straight
              to deletion.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={s.musicbrainz_enabled ?? true}
            onChange={(e) => save.mutate({ musicbrainz_enabled: e.target.checked })}
            disabled={save.isPending}
            className="mt-0.5 size-4 accent-[var(--krill-accent)]"
          />
          <span>
            <span className="font-medium">MusicBrainz suggestions</span>
            <span className="block text-muted-foreground">
              Look albums up on musicbrainz.org (one request a second) and suggest tags and covers.
            </span>
          </span>
        </label>
        <label className="flex flex-col gap-1 text-[13px] font-medium">
          Contact for MusicBrainz (email or URL)
          <Input
            value={form.contact}
            onChange={(e) => set({ contact: e.target.value })}
            placeholder="you@example.com"
            autoComplete="email"
          />
          <span className="font-normal text-muted-foreground">
            MusicBrainz asks every app to say who to contact about its requests. It is sent with each lookup.
          </span>
        </label>
        <div>
          <Button type="submit" disabled={!draft || save.isPending}>
            Save
          </Button>
        </div>
      </form>
      <div className="flex max-w-2xl flex-col gap-2">
        <h3 className="text-[13px] font-medium">Tags every track should have (health check)</h3>
        <RequiredTags
          fields={s.health_required_fields ?? []}
          onChange={(fields) => save.mutate({ health_required_fields: fields })}
        />
      </div>
    </Section>
  )
}

// Organiser tokens (server/app/library/organise.py values_for) and what they hold.
const PATH_TOKENS: [string, string][] = [
  ['albumartist', 'Album artist tag (empty when the file has none)'],
  ['artist', 'Track artist'],
  ['album', 'Album title'],
  ['title', 'Track title'],
  ['year', 'Four-digit year'],
  ['date', 'Full date tag, as written in the file'],
  ['disc', 'Disc number, only on multi-disc albums'],
  ['disctotal', 'Number of discs'],
  ['track', 'Track number'],
  ['tracktotal', 'Number of tracks'],
  ['genre', 'First genre'],
  ['composer', 'Composer'],
  ['ext', 'File extension, lower case (the real extension is always added at the end)'],
  ['filename', 'Current file name without its extension'],
]
// Tag names as Krill reads and writes them (batch edits, health checks, filters as tag:<name>).
const TAG_NAMES: [string, string][] = [
  ['title', 'Track name'],
  ['artist', 'Artist'],
  ['albumartist', 'Album artist'],
  ['album', 'Album'],
  ['label', 'Label (publisher)'],
  ['genre', 'Genre'],
  ['date', 'Year or date'],
  ['tracknumber', 'Track number'],
  ['tracktotal', 'Track total'],
  ['discnumber', 'Disc number'],
  ['disctotal', 'Disc total'],
  ['composer', 'Composer'],
  ['comment', 'Comments'],
]

/** Info button listing every field name for building organiser paths and health checks. */
function FieldNamesButton() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Field names" title="Field names">
          <Info aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl overflow-y-auto">
        <div>
          <DialogTitle>Field Names</DialogTitle>
          <DialogDescription>
            Use these to build your folder and file pattern. Each / starts a new folder; tag values never
            create folders.
          </DialogDescription>
        </div>
        <FieldTable title="Path Tokens" rows={PATH_TOKENS.map(([k, v]) => [`{${k}}`, v])} />
        <ul className="flex list-disc flex-col gap-1 pl-5 text-[13px] text-muted-foreground">
          <li>
            <code className="font-mono text-foreground">{'{track:02}'}</code> pads a number to two digits
            (07).
          </li>
          <li>
            <code className="font-mono text-foreground">{'{albumartist|artist}'}</code> uses the first token
            that has a value.
          </li>
          <li>
            <code className="font-mono text-foreground">{'[{disc}-]'}</code> is left out when a token inside
            it is empty.
          </li>
          <li>
            Example:{' '}
            <code className="font-mono text-foreground">
              {'{albumartist|artist}/{year} - {album}/[{disc}-]{track:02} {title}'}
            </code>
          </li>
        </ul>
        <FieldTable title="Tag Names (batch edits, health checks, filters)" rows={TAG_NAMES} />
      </DialogContent>
    </Dialog>
  )
}

function FieldTable({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <table className="w-full border-collapse text-[13px]">
      <caption className="mb-1 text-left font-bold">{title}</caption>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k} className="border-b border-outline/20">
            <th scope="row" className="py-1.5 pr-4 text-left font-mono font-medium whitespace-nowrap">
              {k}
            </th>
            <td className="py-1.5 text-muted-foreground">{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const PERSONAL_FIELDS: { key: PersonalField; label: string }[] = [
  { key: 'rating', label: 'Rating' },
  { key: 'loved', label: 'Loved' },
  { key: 'play_count', label: 'Play count' },
  { key: 'skip_count', label: 'Skip count' },
  { key: 'last_played', label: 'Last played' },
]
const MODE_LABELS: Record<StorageMode, string> = {
  database: 'Krill only',
  file: 'File only',
  both: 'Krill and file',
}

type Plan = {
  field: PersonalField
  direction: 'to_files' | 'to_database'
  total: number
  truncated: boolean
  changes: {
    track_id: number
    title: string | null
    file: string
    from: string[] | null
    to: string[] | null
  }[]
}

function PersonalSection() {
  const qc = useQueryClient()
  const modes = useQuery({ queryKey: ['storage-modes'], queryFn: getStorageModes })
  const [plan, setPlan] = useState<Plan | null>(null)
  const save = useMutation({
    mutationFn: putStorageModes,
    onSuccess: (m) => {
      qc.setQueryData(['storage-modes'], m)
      toast.success('Saved. Existing values stay where they are until you copy them below.')
    },
    onError: (e) => toast.error(e.message),
  })
  const dryRun = useMutation({
    mutationFn: async (target: { field: PersonalField; direction: Plan['direction'] }) => {
      const job = await waitForJob((await migratePersonal({ ...target, dry_run: true })).id)
      return { ...target, ...(job.result as Omit<Plan, 'field' | 'direction'>) }
    },
    onSuccess: setPlan,
    onError: (e) => toast.error(e.message),
  })
  const apply = useMutation({
    mutationFn: async (p: Plan) =>
      waitForJob((await migratePersonal({ field: p.field, direction: p.direction, dry_run: false })).id),
    onSuccess: (job) => {
      const failed = (job.result?.failed as unknown[] | undefined)?.length ?? 0
      toast[failed ? 'warning' : 'success'](
        `Copied ${String(job.result?.applied ?? 0)}${failed ? `, ${failed} failed` : ''}. You can undo it from History.`,
      )
      setPlan(null)
      void qc.invalidateQueries({ queryKey: ['history'] })
    },
    onError: (e) => toast.error(e.message),
  })

  return (
    <Section
      title="Ratings and Play Statistics"
      description="Choose where each value is kept: in Krill only, in the music file only, or in both. Writing to files on every play is slow and changes the file's modified date, so play statistics default to Krill only."
    >
      {modes.data && (
        <table className="w-full max-w-xl border-collapse text-sm">
          <thead>
            <tr className="border-b-2 border-outline text-left text-[13px] text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">
                Value
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                Stored in
              </th>
              <th scope="col" className="py-2 font-medium">
                Copy existing values
              </th>
            </tr>
          </thead>
          <tbody>
            {PERSONAL_FIELDS.map(({ key, label }) => (
              <tr key={key} className="border-b border-outline/20">
                <th scope="row" className="py-2 pr-3 text-left font-medium">
                  {label}
                </th>
                <td className="py-2 pr-3">
                  <Select
                    aria-label={`${label} stored in`}
                    value={modes.data[key]}
                    onChange={(e) => save.mutate({ ...modes.data, [key]: e.target.value as StorageMode })}
                  >
                    {(Object.keys(MODE_LABELS) as StorageMode[]).map((m) => (
                      <option key={m} value={m}>
                        {MODE_LABELS[m]}
                      </option>
                    ))}
                  </Select>
                </td>
                <td className="flex flex-wrap gap-2 py-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={dryRun.isPending}
                    onClick={() => dryRun.mutate({ field: key, direction: 'to_files' })}
                  >
                    Into files…
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={dryRun.isPending}
                    onClick={() => dryRun.mutate({ field: key, direction: 'to_database' })}
                  >
                    Into Krill…
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <Dialog open={plan !== null} onOpenChange={(open) => !open && setPlan(null)}>
        <DialogContent className="max-w-2xl">
          {plan && (
            <>
              <DialogTitle>
                {plan.total === 0
                  ? 'Nothing to Copy'
                  : `Copy ${plural(plan.total, 'Value')} ${plan.direction === 'to_files' ? 'into Files' : 'into Krill'}?`}
              </DialogTitle>
              <DialogDescription>
                This is a dry run: nothing has changed yet. Values are only added or updated, never removed.
              </DialogDescription>
              {plan.total > 0 && (
                <ul className="max-h-80 overflow-y-auto border-y-2 border-outline text-[13px]">
                  {plan.changes.slice(0, 200).map((c) => (
                    <li
                      key={c.track_id}
                      className="flex justify-between gap-3 border-b border-outline/20 py-1.5"
                    >
                      <span className="min-w-0 truncate">{c.title ?? c.file}</span>
                      <span className="shrink-0 font-mono">
                        {(c.from ?? ['–']).join('; ')} → {(c.to ?? ['–']).join('; ')}
                      </span>
                    </li>
                  ))}
                  {plan.changes.length > 200 && (
                    <li className="py-1.5 text-muted-foreground">…and {plan.total - 200} more</li>
                  )}
                </ul>
              )}
              <div className="flex justify-end gap-2">
                <DialogClose asChild>
                  <Button variant="outline">{plan.total ? 'Cancel' : 'Close'}</Button>
                </DialogClose>
                {plan.total > 0 && (
                  <Button onClick={() => apply.mutate(plan)} disabled={apply.isPending}>
                    {apply.isPending ? 'Copying…' : `Copy ${plural(plan.total, 'value')}`}
                  </Button>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </Section>
  )
}
