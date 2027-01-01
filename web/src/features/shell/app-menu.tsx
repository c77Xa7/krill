import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AudioLines,
  Bot,
  Combine,
  Download,
  HeartPulse,
  InfinityIcon,
  LogOut,
  Menu,
  RefreshCw,
  Search,
  Server,
  Settings,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { useState, type MouseEvent, type Ref } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { logout, me } from '@/features/auth/api'
import { emptyTrash, getSettings, getTrash, listScanRuns, startScan, type Job } from '@/features/library/api'
import { plural } from '@/features/library/format'
import { jobToast } from '@/features/plans/apply-toast'
import { formatBytes } from '@/features/downloads/api'
import { openCommandMenu } from '@/features/shell/command-menu'
import { openAssistant } from '@/features/shell/context-panel'
import { itemDialog } from '@/features/shell/item-actions'
import { ModeSwitch } from '@/features/shell/mode-switch'
import { useLocal } from '@/lib/connection'
import { growInto } from '@/lib/item-transition'
import { useMayDelete, useMayEdit } from '@/lib/profile'
import { cn } from '@/lib/utils'

/** Opens the command menu (Ctrl K). */
export function SearchButton() {
  return (
    <Button
      variant="outline"
      size="icon-sm"
      aria-label="Search"
      title="Search (Ctrl K)"
      onClick={openCommandMenu}
    >
      <Search aria-hidden="true" />
    </Button>
  )
}

const TILE =
  "h-20 min-w-0 flex-col gap-1.5 px-1 text-center text-[13px] leading-tight whitespace-normal max-md:h-22 max-[380px]:text-[12px] [&_svg:not([class*='size-'])]:size-5 max-md:[&_svg:not([class*='size-'])]:size-6"

/** The menu: colour mode, then tall buttons three to a row (Assistant, Health, Tidy Values; Downloads,
 * Rescan, Trash), then the signed-in user with sign-out beside Settings. Phones have it at the right of
 * the top bar, where its button also says how many proposals wait for review. */
export function AppMenu({
  align = 'end',
  size = 'icon-sm',
  assistant,
  ref,
}: {
  align?: 'start' | 'end'
  size?: 'icon' | 'icon-sm'
  assistant?: { waiting: number; onOpen: () => void }
  ref?: Ref<HTMLButtonElement>
}) {
  const [open, setOpen] = useState(false)
  const waiting = assistant?.waiting ?? 0
  const navigate = useNavigate()
  const user = useQuery({ queryKey: ['me'], queryFn: me })
  const edits = useMayEdit()
  const deletes = useMayDelete()
  const local = useLocal()
  async function onSignOut() {
    await logout()
    navigate('/login', { replace: true, state: { signedOut: true } })
  }
  function openProfile(e: MouseEvent<HTMLAnchorElement>) {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return // a new tab
    e.preventDefault()
    growInto(
      e.currentTarget,
      () => {
        setOpen(false)
        navigate('/settings#your-sign-in')
      },
      () => document.getElementById('settings-your-sign-in')?.closest<HTMLElement>('[role=dialog]') ?? null,
    )
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={ref}
          variant="outline"
          size={size}
          className="relative"
          aria-label={waiting ? `Menu, ${waiting} waiting for review` : 'Menu'}
          title="Menu"
        >
          <Menu aria-hidden="true" />
          {waiting > 0 && <Waiting count={waiting} className="absolute -top-1 -right-1" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent data-app-menu="" align={align} className="flex w-80 flex-col gap-3">
        <ModeSwitch />
        {!local && (
          <div data-tiles="" className="grid grid-cols-3 gap-2">
            <Button
              variant="outline"
              className={TILE}
              aria-label={waiting ? `Assistant, ${waiting} waiting for review` : undefined}
              onClick={() => {
                setOpen(false)
                if (assistant) assistant.onOpen()
                else openAssistant(navigate)
              }}
            >
              <Bot aria-hidden="true" /> Assistant
              {waiting > 0 && <Waiting count={waiting} className="absolute top-1 right-1" />}
            </Button>
            {edits && (
              <>
                <LinkTile to="/health" Icon={HeartPulse} label="Health" onGo={() => setOpen(false)} />
                <LinkTile to="/tidy" Icon={Combine} label="Tidy Values" onGo={() => setOpen(false)} />
              </>
            )}
            <LinkTile to="/downloads" Icon={Download} label="Downloads" onGo={() => setOpen(false)} />
            {edits && <RescanButton onStart={() => setOpen(false)} />}
            {deletes && <EmptyTrashButton open={open} onDone={() => setOpen(false)} />}
            {/* Two across the grid: a seventh tile would stand alone. */}
            <div className="col-span-full grid grid-cols-2 gap-2">
              <Button
                variant="outline"
                className="h-12 text-[13px]"
                onClick={() => {
                  setOpen(false)
                  itemDialog.open({ kind: 'auto-dj' })
                }}
              >
                <InfinityIcon aria-hidden="true" /> Auto-DJ
              </Button>
              <Button variant="outline" className="h-12 text-[13px]" asChild>
                <Link to="/play-history" onClick={() => setOpen(false)}>
                  <AudioLines aria-hidden="true" /> Play History
                </Link>
              </Button>
            </div>
          </div>
        )}
        <div data-menu-foot="" className="grid grid-cols-2 gap-2">
          {/* One button in two parts, 2:1: whose profile this is, and out of it. */}
          {local ? (
            <Button variant="outline" className="h-12 text-[13px]" asChild>
              <Link to="/connect">
                <Server aria-hidden="true" /> Connect a server
              </Link>
            </Button>
          ) : (
            <div className="grid min-w-0 grid-cols-[2fr_1fr]">
              <Button variant="outline" className="h-12 min-w-0 rounded-r-none px-2 text-[13px]" asChild>
                <Link
                  to="/settings#your-sign-in"
                  onClick={openProfile}
                  aria-label={`${user.data?.username ?? ''}, your profile`}
                  title={user.data?.username}
                >
                  <span className="truncate">{user.data?.username ?? '…'}</span>
                </Link>
              </Button>
              <Button
                variant="outline"
                className="-ml-0.5 h-12 min-w-0 rounded-l-none px-0"
                onClick={onSignOut}
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut aria-hidden="true" />
              </Button>
            </div>
          )}
          <Button variant="outline" className="h-12 text-[13px]" asChild>
            <Link to="/settings" onClick={() => setOpen(false)}>
              <Settings aria-hidden="true" /> Settings
            </Link>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function LinkTile({
  to,
  Icon,
  label,
  onGo,
}: {
  to: string
  Icon: LucideIcon
  label: string
  onGo: () => void
}) {
  return (
    <Button variant="outline" className={TILE} asChild>
      <Link to={to} onClick={onGo}>
        <Icon aria-hidden="true" /> {label}
      </Link>
    </Button>
  )
}

/** How many AI proposals wait for review; the button's name says it to screen readers. */
function Waiting({ count, className }: { count: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-5 items-center justify-center rounded-full border-2 border-outline bg-primary text-[11px] font-bold text-primary-foreground',
        className,
      )}
    >
      {count}
    </span>
  )
}

/** What a finished scan found, over all music folders. */
async function scanned(job: Job) {
  const ids = ((job.result?.runs ?? []) as { scan_run_id: number }[]).map((r) => r.scan_run_id)
  if (!ids.length) return { message: 'Nothing scanned', warning: 'Add a music folder in Settings first.' }
  const runs = (await listScanRuns()).filter((r) => ids.includes(r.id))
  const sum = (key: 'added' | 'changed' | 'removed') => runs.reduce((n, r) => n + r[key], 0)
  const found = [
    [sum('added'), 'added'],
    [sum('changed'), 'changed'],
    [sum('removed'), 'missing'],
  ].filter(([n]) => n)
  const failed = runs.filter((r) => r.status === 'failed')
  return {
    message: found.length
      ? `Library scanned: ${found.map(([n, what]) => `${n.toLocaleString()} ${what}`).join(', ')}`
      : 'Library scanned: nothing new',
    warning: failed.length
      ? `${plural(failed.length, 'music folder')} could not be scanned: ${failed[0].message ?? 'see Settings, Scanning'}`
      : undefined,
  }
}

/** Looks for new, changed and missing files now, as "Rescan now" in Settings does. */
function RescanButton({ onStart }: { onStart: () => void }) {
  const qc = useQueryClient()
  const busy = useIsMutating({ mutationKey: ['rescan'] }) > 0
  const scan = useMutation({
    mutationKey: ['rescan'],
    mutationFn: () => jobToast(qc, 'Scanning the library', () => startScan(false), scanned),
    onSettled: () => {
      for (const key of ['roots', 'scan-runs']) void qc.invalidateQueries({ queryKey: [key] })
    },
  })
  return (
    <Button
      variant="outline"
      className={TILE}
      disabled={busy}
      title="Look for new, changed and missing files"
      onClick={() => {
        scan.mutate()
        onStart()
      }}
    >
      <RefreshCw aria-hidden="true" /> {busy ? 'Scanning…' : 'Rescan'}
    </Button>
  )
}

/** Empties Krill's trash folder for good. Off while deletes bypass the trash (nothing goes there then). */
function EmptyTrashButton({ open, onDone }: { open: boolean; onDone: () => void }) {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const trash = useQuery({ queryKey: ['trash'], queryFn: getTrash, enabled: open })
  const empty = useMutation({
    mutationFn: emptyTrash,
    onSuccess: (t) => {
      void qc.invalidateQueries({ queryKey: ['trash'] })
      toast.success(`Emptied Krill’s trash (${t.files.toLocaleString()} files, ${formatBytes(t.bytes)})`)
      onDone()
    },
    onError: (e) => toast.error(e.message),
  })
  const off = settings.data?.bypass_trash
  const t = trash.data
  function onClick() {
    if (!t) return
    if (
      confirm(
        `Empty Krill’s trash? ${t.files.toLocaleString()} files (${formatBytes(t.bytes)}) are deleted for good, and undo can no longer bring them back.`,
      )
    )
      empty.mutate()
  }
  return (
    <Button
      variant="outline"
      className={TILE}
      onClick={onClick}
      disabled={!t || off || t.files === 0 || empty.isPending}
      title={t?.files && !off ? 'Empty Trash' : undefined}
    >
      <Trash2 aria-hidden="true" />
      <span>
        Trash
        <span className="block text-[11px] font-normal text-muted-foreground">
          {off ? 'Off' : t?.files ? formatBytes(t.bytes) : 'Empty'}
        </span>
      </span>
    </Button>
  )
}
