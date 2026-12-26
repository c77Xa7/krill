import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from '@/lib/toast'

import { Select } from '@/components/ui/select'
import { getSettings, putSettings, type LibrarySettings } from '@/features/library/api'
import { listConvertFormats } from '@/features/plans/api'
import { qualityLabel } from '@/features/plans/plan-dialogs'
import { ConvertLibraryButton } from '@/features/settings/convert-library-dialog'
import { Section } from '@/features/settings/section'

// Formats a new file can be converted from, by codec (server/app/library/schemas.py AUTO_CONVERT_SOURCES).
const SOURCES: [string, string][] = [
  ['flac', 'FLAC'],
  ['alac', 'Apple Lossless'],
  ['wave', 'WAV'],
  ['aiff', 'AIFF'],
  ['wavpack', 'WavPack'],
  ['monkeysaudio', 'Monkey’s Audio'],
  ['mp3', 'MP3'],
  ['aac', 'AAC'],
  ['opus', 'Opus'],
  ['vorbis', 'Ogg Vorbis'],
  ['asf', 'WMA'],
]

/** Convert new files from the formats the user ticks into one format, as a scan finds them. */
export function AutoConvertSection() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const formats = useQuery({
    queryKey: ['convert-formats'],
    queryFn: listConvertFormats,
    staleTime: Infinity,
  })
  const save = useMutation({
    mutationFn: putSettings,
    onSuccess: (s) => {
      qc.setQueryData(['library-settings'], s)
      toast.success('Saved')
    },
    onError: (e) => toast.error(e.message),
  })
  const s = settings.data
  if (!s) return null
  const put = (patch: Partial<LibrarySettings>) => save.mutate(patch)
  const on = s.organiser_auto_convert ?? false
  const from = s.organiser_auto_convert_from ?? ['flac']
  const format = s.organiser_auto_convert_format ?? 'mp3'
  const spec = formats.data?.find((f) => f.format === format)
  const quality = s.organiser_auto_convert_quality ?? spec?.qualities[0] ?? ''
  return (
    <Section
      title="Converting New Files"
      description="Convert new files to the format you choose as a scan finds them, for example FLAC to 320 kbps MP3. With “Organise new files automatically” on, the converted files go where the organiser pattern puts them. Convert library converts every file you already have."
    >
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => put({ organiser_auto_convert: e.target.checked })}
          disabled={save.isPending}
          className="mt-0.5"
        />
        <span>
          <span className="font-medium">Convert new files automatically</span>
          <span className="block text-muted-foreground">
            Runs at once when a scan finds new files (not on a library folder’s first scan). Tags and covers
            are copied. The originals go to Krill’s trash folder on the server once each conversion succeeds,
            and every change is logged and can be undone from Changes.
          </span>
        </span>
      </label>
      <fieldset className="flex flex-col gap-2" disabled={!on || save.isPending}>
        <legend className="mb-1 text-[13px] font-medium">Convert files in these formats</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {SOURCES.map(([id, label]) => (
            <label key={id} className="flex items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                checked={from.includes(id)}
                onChange={(e) =>
                  put({
                    organiser_auto_convert_from: e.target.checked
                      ? [...from, id]
                      : from.filter((f) => f !== id),
                  })
                }
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid max-w-xl gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-[13px] font-medium">
          Into
          <Select
            value={format}
            disabled={!on || save.isPending}
            onChange={(e) => {
              const next = formats.data?.find((f) => f.format === e.target.value)
              put({
                organiser_auto_convert_format: e.target.value,
                organiser_auto_convert_quality: next?.qualities[0] ?? '',
              })
            }}
          >
            {(formats.data ?? []).map((f) => (
              <option key={f.format} value={f.format}>
                {f.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-[13px] font-medium">
          Quality
          <Select
            value={quality}
            disabled={!on || save.isPending || (spec?.qualities.length ?? 0) < 2}
            onChange={(e) => put({ organiser_auto_convert_quality: e.target.value })}
          >
            {(spec?.qualities ?? []).map((v) => (
              <option key={v} value={v}>
                {qualityLabel(format, v)}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={s.organiser_auto_convert_never_up ?? true}
          onChange={(e) => put({ organiser_auto_convert_never_up: e.target.checked })}
          disabled={!on || save.isPending}
          className="mt-0.5"
        />
        <span>
          <span className="font-medium">Never convert up in bitrate</span>
          <span className="block text-muted-foreground">
            A file below the quality above keeps its own bitrate, so a 160 kbps AAC file becomes a 160 kbps
            MP3, not a 320 kbps one. A file that could only go up, such as an MP3 into FLAC, is left as it is.
          </span>
        </span>
      </label>
      <ConvertLibraryButton />
    </Section>
  )
}
