import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Fold } from '@/components/ui/fold'
import { Input } from '@/components/ui/input'
import { plural } from '@/features/library/format'
import {
  listShareLinks,
  putShareSettings,
  revokeShareLink,
  useShareSettings,
  type ShareSettings,
} from '@/features/share/api'
import { CopyrightWarning } from '@/features/share/share-dialog'
import { Section } from '@/features/settings/section'

const day = (iso: string) => new Date(iso).toLocaleDateString()

/** Settings › Shared Links: the on/off switch (off by default), the public address and the
 * list of links with Revoke (docs/share-links.md). */
export function ShareSection() {
  const qc = useQueryClient()
  const settings = useShareSettings()
  const on = !!settings.data?.enabled
  const links = useQuery({ queryKey: ['share-links'], queryFn: listShareLinks, enabled: on })
  const [address, setAddress] = useState<string | null>(null)
  const [flip, setFlip] = useState<boolean | null>(null)
  const save = useMutation({
    mutationFn: (s: ShareSettings) => putShareSettings(s),
    onError: (e) => {
      toast.error(e.message)
    },
    onSuccess: (s) => {
      qc.setQueryData(['share-settings'], s)
      setAddress(null)
    },
  })
  const revoke = useMutation({
    mutationFn: revokeShareLink,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['share-links'] }),
    onError: (e) => toast.error(e.message),
  })
  const publicUrl = address ?? settings.data?.public_url ?? ''

  function toggle(enabled: boolean) {
    setFlip(enabled) // the switch moves at once; a failure puts it back
    save.mutate({ enabled, public_url: settings.data?.public_url ?? '' }, { onSettled: () => setFlip(null) })
  }

  function onSave(e: FormEvent) {
    e.preventDefault()
    save.mutate({ enabled: on, public_url: publicUrl })
  }

  return (
    <Section
      title="Shared Links"
      description="Album share links give anyone with the link one album to play, at /s/ on this server, without signing in. Expose only /s/ to the internet (docs/share-links.md)."
    >
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={flip ?? on}
          disabled={!settings.data || save.isPending}
          onChange={(e) => toggle(e.target.checked)}
          className="mt-0.5"
        />
        <span>
          <span className="font-medium">Album share links</span>
          <span className="block text-muted-foreground">
            Off: albums have no Share link item, and every link stops working until you turn this on again.
          </span>
        </span>
      </label>
      <CopyrightWarning />
      {on && (
        <>
          <form onSubmit={onSave} className="flex max-w-xl flex-col gap-1.5">
            <label htmlFor="share-public-url" className="text-[13px] font-medium">
              Public address (optional)
            </label>
            <div className="button-row flex-nowrap">
              <Input
                id="share-public-url"
                placeholder="https://krill.example.ts.net"
                value={publicUrl}
                onChange={(e) => setAddress(e.target.value)}
              />
              <Button type="submit" variant="outline" disabled={address === null || save.isPending}>
                Save
              </Button>
            </div>
            <p className="text-[12px] text-muted-foreground">
              Where people reach /s/ links, if not at the address you use. New links start with it.
            </p>
          </form>
          {links.isError && <p className="text-[13px]">{links.error.message}</p>}
          {links.data?.length === 0 && <p className="text-[13px] text-muted-foreground">No links yet.</p>}
          {!!links.data?.length && (
            <Fold title="Links made so far" count={links.data.length}>
              <ul aria-label="Shared links" className="flex flex-col">
                {links.data.map((l) => (
                  <li
                    key={l.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-outline py-2 text-[13px] first:border-t-0"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">
                        {l.album_title} · {l.album_artist}
                      </span>
                      <span className="block text-muted-foreground">
                        {[
                          l.status === 'active' ? `Until ${day(l.expires_at)}` : l.status,
                          l.max_views
                            ? `${l.views} of ${plural(l.max_views, 'view')}`
                            : plural(l.views ?? 0, 'view'),
                          l.max_plays
                            ? `${l.plays} of ${plural(l.max_plays, 'play')}`
                            : plural(l.plays, 'play'),
                          // 0 is no ZIP, and an older server says nothing.
                          ...(l.max_zips
                            ? [`${l.zips} of ${plural(l.max_zips, 'ZIP')}`]
                            : l.max_zips === null
                              ? [plural(l.zips, 'ZIP')]
                              : []),
                          l.transcode ? l.transcode.replace('-', ' ').toUpperCase() + ' kbps' : 'Original',
                          l.last_used_at ? `last used ${day(l.last_used_at)}` : 'not used yet',
                        ].join(' · ')}
                      </span>
                    </span>
                    {l.status === 'active' && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={revoke.isPending}
                        aria-label={`Revoke the link to ${l.album_title}`}
                        onClick={() => revoke.mutate(l.id)}
                      >
                        Revoke
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </Fold>
          )}
        </>
      )}
    </Section>
  )
}
