import { useMutation, useQueryClient } from '@tanstack/react-query'
import { FileUp } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { plural } from '@/features/library/format'
import { importStatic, type StaticImport } from '@/features/radio/api'
import { Section } from '@/features/settings/section'
import { useLocal } from '@/lib/connection'

/** One line per kind of thing imported. */
export function summary(r: StaticImport, local = false): string[] {
  const counts = (added: number, updated: number, skipped: number, one: string, many?: string) =>
    `${plural(added + updated + skipped, one, many)}: ${added} added, ${updated} updated, ${skipped} skipped`
  return [
    counts(r.stations_added, r.stations_updated, r.stations_skipped, 'station'),
    counts(r.mixes_added, r.mixes_updated, r.mixes_skipped, 'mix', 'mixes'),
    plural(r.terms_added, 'new genre, mood or style', 'new genres, moods and styles'),
    ...(local ? [] : [`${plural(r.images_stored, 'station image')} stored`]),
    ...(r.images_not_kept
      ? [
          `${plural(r.images_not_kept, 'station image')} not kept: ${local ? 'without a server, Krill shows only pictures from the web' : 'not a readable JPEG or PNG'}`,
        ]
      : []),
  ]
}

/** Import the stations, mixes and lists from a STATIC radio app backup zip. */
export function StaticImportSection() {
  const qc = useQueryClient()
  const local = useLocal()
  const [file, setFile] = useState<File | null>(null)
  const run = useMutation({
    mutationFn: () => importStatic(file as File),
    onSuccess: () =>
      Promise.all(['radio', 'mixes', 'vocab'].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (file) run.mutate()
  }
  return (
    <Section
      title="Import from STATIC"
      description="Bring in the stations, mixes, genres, moods and styles from a STATIC radio app backup (.zip). Importing the same backup again updates them instead of adding copies."
    >
      <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[13px] font-medium">
          Backup file (.zip)
          <input
            type="file"
            accept=".zip,application/zip"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="text-sm"
          />
        </label>
        <Button type="submit" disabled={!file || run.isPending}>
          <FileUp aria-hidden="true" /> {run.isPending ? 'Importing…' : 'Import'}
        </Button>
      </form>
      {run.data && (
        <div role="status" className="flex flex-col gap-1">
          <ul className="list-disc pl-5">
            {summary(run.data, local).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {run.data.skipped.length > 0 && (
            <details>
              <summary className="cursor-pointer text-muted-foreground">Why Entries Were Skipped</summary>
              <ul className="list-disc pl-5 text-muted-foreground">
                {run.data.skipped.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </Section>
  )
}
