import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'

import { parseChangelog, type Version } from '@/features/settings/changelog'
import { Section } from '@/features/settings/section'

import { version as thisVersion } from '../../../package.json'

/** The changelog this app was built with: a part of its own, loaded when it is looked at. */
const load = async () => parseChangelog((await import('../../../../CHANGELOG.md?raw')).default)

const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { dateStyle: 'long' })

/** `code` in the changelog's text. */
const text = (s: string) =>
  s.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : <span key={i}>{part}</span>))

/** Settings, Version History. */
export function VersionsSection() {
  const versions = useQuery({ queryKey: ['changelog'], queryFn: load, staleTime: Infinity })
  return (
    <Section title="Changes" description={`This is Krill ${thisVersion}.`}>
      {versions.isError && <p className="text-destructive">The version history could not be loaded.</p>}
      {versions.data?.map((v) => (
        <VersionChanges key={v.version ?? 'newest'} version={v} />
      ))}
    </Section>
  )
}

function VersionChanges({ version: v }: { version: Version }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-bold">
        {v.version ? `Version ${v.version}` : 'Newest changes'}
        {v.date && <span className="font-normal text-muted-foreground"> · {day(v.date)}</span>}
      </h3>
      {v.groups.map((g) => (
        <details key={g.title} className="group/changes rounded-lg border-2 border-outline bg-surface-raised">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-md px-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
            <span className="flex-1">{g.title}</span>
            <span className="text-muted-foreground tabular-nums">{g.items.length}</span>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open/changes:rotate-90"
              aria-hidden="true"
            />
          </summary>
          <ul className="flex list-disc flex-col gap-2 pr-3 pb-3 pl-8 text-sm">
            {g.items.map((item) => (
              <li key={item} className="max-w-[70ch]">
                {text(item)}
              </li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  )
}
