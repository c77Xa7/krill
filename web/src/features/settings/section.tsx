import {
  Activity,
  ArrowLeft,
  Car,
  ChevronRight,
  DatabaseBackup,
  Download,
  FilePen,
  History,
  Import,
  Library,
  Lightbulb,
  MonitorSmartphone,
  Palette,
  Play,
  Server,
  Settings,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { createContext, useContext, useId, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

/** Inside a Settings group's dialog, sections render as headed parts of one page. */
const InGroup = createContext(false)

const ICONS: Record<string, LucideIcon> = {
  Appearance: Palette,
  Library: Library,
  'Profiles and Sign-In': Users,
  'File Management': FilePen,
  'Playback and Streaming': Play,
  'Apps and Services': MonitorSmartphone,
  'Backups and Logs': DatabaseBackup,
  Downloads: Download,
  Jobs: Activity,
  History: History,
  'Version History': Sparkles,
  'Feature Requests': Lightbulb,
  'Connect a Server': Server,
  'Android Auto': Car,
  'Import from MusicBee': Import,
  'Import from STATIC': Import,
}

const CARD =
  'press flex w-full items-center gap-3 rounded-lg border-2 border-outline bg-surface-raised p-4 text-left font-bold hover:bg-accent'
const CARD_FOCUS =
  'has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring'

function CardBody({ title }: { title: string }) {
  const Icon = ICONS[title] ?? Settings
  return (
    <>
      <Icon className="size-5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </>
  )
}

const BACK = {
  variant: 'ghost',
  size: 'sm',
  className: '-ml-2 self-start',
  'aria-label': 'Back to Settings',
} as const

/** Back to the Settings grid, at the top of a page opened from it (Jobs, History, ...). */
export function BackToSettings() {
  return (
    <Button {...BACK} asChild>
      <Link to="/settings">
        <ArrowLeft aria-hidden="true" /> Back
      </Link>
    </Button>
  )
}

/** A Settings card that opens a page of its own (Jobs, History). With a description it is
 * as large as the group cards it sits among. */
export function SettingsLink({
  title,
  to,
  description,
}: {
  title: string
  to: string
  description?: string
}) {
  const id = useId()
  const Icon = ICONS[title] ?? Settings
  if (description)
    return (
      // As the group cards: the title is the link and stretches over the card.
      <div className={`${CARD} ${CARD_FOCUS} relative h-full items-start p-5`}>
        <Icon className="size-6 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <Link
            to={to}
            aria-describedby={`${id}-d`}
            className="block text-base outline-none after:absolute after:inset-0 after:rounded-lg"
          >
            {title}
          </Link>
          <p id={`${id}-d`} className="mt-1 text-[13px] font-normal text-muted-foreground">
            {description}
          </p>
        </div>
        <ChevronRight className="size-4 shrink-0 self-center text-muted-foreground" aria-hidden="true" />
      </div>
    )
  return (
    <Link to={to} className={CARD}>
      <CardBody title={title} />
    </Link>
  )
}

const slug = (title: string) => 'settings-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-')

/** Whether /settings#… leads to this section: the hash names its first word ("subsonic"), or all
 * of it ("library-tabs", from search). */
function leadsTo(title: string, hash: string) {
  const h = hash.slice(1).toLowerCase()
  return h !== '' && (title.toLowerCase().split(' ')[0] === h || slug(title) === `settings-${h}`)
}

/** A Settings card that opens a dialog with the sections of one area (Appearance, File
 * management…), each under its own heading. `sections` are the
 * titles of the sections inside, in order. With `button` it is a plain button with the description
 * beside it, as two cells of the caller's grid. */
export function SettingsGroup({
  title,
  description,
  sections,
  button = false,
  children,
}: {
  title: string
  description: string
  sections: string[]
  button?: boolean
  children: ReactNode
}) {
  // /settings#subsonic opens the group holding "Subsonic apps". Each new visit to such a link opens
  // it again.
  const location = useLocation()
  const match = sections.find((t) => leadsTo(t, location.hash))
  const [open, setOpen] = useState(!!match)
  const [visit, setVisit] = useState(location.key)
  if (visit !== location.key) {
    setVisit(location.key)
    if (match) setOpen(true)
  }
  const id = useId()
  const Icon = ICONS[title] ?? Settings
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {button ? (
        <>
          <DialogTrigger asChild>
            <Button variant="outline" aria-describedby={`${id}-d`}>
              <Icon aria-hidden="true" /> {title}
            </Button>
          </DialogTrigger>
          <p id={`${id}-d`} className="text-sm text-muted-foreground">
            {description}
          </p>
        </>
      ) : (
        // The title is the button (its name); it stretches over the card, and the description describes it.
        <div className={`${CARD} ${CARD_FOCUS} relative h-full items-start p-5`}>
          <Icon className="size-6 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <DialogTrigger asChild>
              <button
                type="button"
                aria-describedby={`${id}-d`}
                className="block text-left text-base font-bold outline-none after:absolute after:inset-0 after:rounded-lg"
              >
                {title}
              </button>
            </DialogTrigger>
            <p id={`${id}-d`} className="mt-1 text-[13px] font-normal text-muted-foreground">
              {description}
            </p>
          </div>
          <ChevronRight className="size-4 shrink-0 self-center text-muted-foreground" aria-hidden="true" />
        </div>
      )}
      <DialogContent
        className="max-w-3xl overflow-y-auto max-md:h-[92dvh]"
        onOpenAutoFocus={(e) => {
          if (!match) return
          e.preventDefault()
          document.getElementById(slug(match))?.scrollIntoView({ block: 'start' })
        }}
      >
        <DialogClose asChild>
          <Button {...BACK} className={`${BACK.className} -mb-2`}>
            <ArrowLeft aria-hidden="true" /> Back
          </Button>
        </DialogClose>
        <div>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="mt-1 max-w-[65ch]">{description}</DialogDescription>
        </div>
        <InGroup.Provider value={true}>
          <div className="flex flex-col gap-4">{children}</div>
        </InGroup.Provider>
      </DialogContent>
    </Dialog>
  )
}

/** Links to pages of a group's area (Jobs, History…), at the foot of its dialog. */
export function SettingsLinks({ children }: { children: ReactNode }) {
  return (
    <section aria-label="Pages" className="grid gap-2 sm:grid-cols-2">
      {children}
    </section>
  )
}

export function Section({
  title,
  description,
  folded = false,
  children,
}: {
  title: string
  description?: ReactNode
  /** Long ones wait behind their heading, closed until it is pressed or a link leads to them. */
  folded?: boolean
  children: ReactNode
}) {
  const id = useId()
  const inGroup = useContext(InGroup)
  const [linked] = useState(() => leadsTo(title, window.location.hash))
  const text = description && <p className="mt-1 max-w-[65ch] text-muted-foreground">{description}</p>
  return (
    <section
      id={slug(title)}
      aria-labelledby={id}
      className={
        inGroup
          ? // Each section on a background of its own, so neighbours read as separate things.
            'flex scroll-mt-4 flex-col gap-4 rounded-xl border-2 border-outline/20 bg-page p-5 max-md:p-4'
          : 'flex flex-col gap-4 border-b-2 border-outline p-6 last:border-b-0'
      }
    >
      {folded ? (
        <details open={linked} className="group/fold">
          <summary className="flex cursor-pointer list-none items-center gap-3 rounded-md [&::-webkit-details-marker]:hidden">
            <h2 id={id} className="min-w-0 flex-1 text-lg font-bold">
              {title}
            </h2>
            <ChevronRight
              className="size-5 shrink-0 text-muted-foreground transition-transform duration-200 group-open/fold:rotate-90"
              aria-hidden="true"
            />
          </summary>
          {text}
          <div className="mt-4 flex flex-col gap-4">{children}</div>
        </details>
      ) : (
        <>
          <div>
            <h2 id={id} className="text-lg font-bold">
              {title}
            </h2>
            {text}
          </div>
          {children}
        </>
      )}
    </section>
  )
}
