import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Copy } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  createShareLink,
  shareDialog,
  shareOn,
  shareUrl,
  useShareSettings,
  type ShareLinkCreated,
} from '@/features/share/api'

const EXPIRY = [
  [1, '1 day'],
  [7, '7 days'],
  [30, '30 days'],
  [90, '90 days'],
] as const

const QUALITY = [
  ['', 'Original files'],
  ['mp3-192', 'MP3 192 kbps'],
  ['mp3-320', 'MP3 320 kbps'],
  ['aac-256', 'AAC 256 kbps'],
  ['opus-160', 'Opus 160 kbps'],
] as const

/** Shown where links are turned on and where one is made. */
export function CopyrightWarning() {
  return (
    <p className="rounded-lg border-2 border-outline bg-warning px-3 py-2 text-[13px] font-medium text-warning-foreground">
      <strong className="font-semibold">Only share music you may share.</strong> Sharing copyrighted music
      without the owner’s permission is not permitted. You are responsible for what your links give out.
    </p>
  )
}

/** Mounted once in the app shell: keeps the menu item in step with the setting, and shows the
 * share dialog when an album menu asks for it. */
export function ShareHost() {
  const settings = useShareSettings()
  const target = shareDialog.use()
  const on = !!settings.data?.enabled
  useEffect(() => shareOn.set(on), [on])
  if (!target || !on) return null
  return (
    <ShareDialog
      key={target.albumId}
      albumId={target.albumId}
      title={target.title}
      publicUrl={settings.data?.public_url ?? ''}
      onClose={() => shareDialog.set(null)}
    />
  )
}

function ShareDialog({
  albumId,
  title,
  publicUrl,
  onClose,
}: {
  albumId: number
  title: string
  publicUrl: string
  onClose: () => void
}) {
  const qc = useQueryClient()
  const [days, setDays] = useState(7)
  const [views, setViews] = useState('')
  const [plays, setPlays] = useState('')
  const [zip, setZip] = useState(false)
  const [zips, setZips] = useState('')
  const [quality, setQuality] = useState('')
  const [made, setMade] = useState<ShareLinkCreated | null>(null)
  const create = useMutation({
    mutationFn: () =>
      createShareLink({
        album_id: albumId,
        expires_days: days,
        max_views: views ? Number(views) : null,
        max_plays: plays ? Number(plays) : null,
        max_zips: zip ? (zips ? Number(zips) : null) : 0,
        transcode: quality || null,
      }),
    onSuccess: (link) => {
      setMade(link)
      void qc.invalidateQueries({ queryKey: ['share-links'] })
    },
    onError: (e) => toast.error(e.message),
  })
  const url = made ? shareUrl(made.path, publicUrl) : ''

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    create.mutate()
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      toast.success('Link copied')
    } catch {
      toast.error('Couldn’t copy. Select the link and copy it yourself.')
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogTitle>Share Link</DialogTitle>
        <DialogDescription>
          For “{title}”. Anyone with the link can play this album, and nothing else, until it expires.
        </DialogDescription>
        {made ? (
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-[13px] font-medium">
              Link
              <Input readOnly value={url} onFocus={(e) => e.target.select()} className="font-mono" />
            </label>
            <p className="text-[13px] text-muted-foreground">
              Krill shows this link only now. Revoke it any time in Settings › Shared Links.
            </p>
            <div className="button-row justify-end">
              <Button variant="outline" onClick={onClose}>
                Close
              </Button>
              <Button onClick={() => void copy()}>
                <Copy aria-hidden="true" /> Copy link
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="flex flex-col gap-3">
            <CopyrightWarning />
            <label className="flex flex-col gap-1 text-[13px] font-medium">
              Expires after
              <Select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {EXPIRY.map(([d, label]) => (
                  <option key={d} value={d}>
                    {label}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-medium">
              View limit (visits, optional)
              <Input
                type="number"
                min={1}
                max={100000}
                placeholder="No limit"
                value={views}
                onChange={(e) => setViews(e.target.value)}
              />
              <span className="font-normal text-muted-foreground">
                The same person coming back within six hours counts once.
              </span>
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-medium">
              Play limit (track plays, optional)
              <Input
                type="number"
                min={1}
                max={100000}
                placeholder="No limit"
                value={plays}
                onChange={(e) => setPlays(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-medium">
              Quality
              <Select value={quality} onChange={(e) => setQuality(e.target.value)}>
                {QUALITY.map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={zip}
                onChange={(e) => setZip(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">Allow downloading the album as a ZIP</span>
                <span className="block text-muted-foreground">In the quality chosen above.</span>
              </span>
            </label>
            {zip && (
              <label className="flex flex-col gap-1 text-[13px] font-medium">
                ZIP limit (downloads, optional)
                <Input
                  type="number"
                  min={1}
                  max={100000}
                  placeholder="No limit"
                  value={zips}
                  onChange={(e) => setZips(e.target.value)}
                />
              </label>
            )}
            <div className="button-row justify-end">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={create.isPending}>
                Create link
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
