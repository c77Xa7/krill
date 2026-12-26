import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Trash2, Users } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { initials } from '@/features/browse/cover-grid'
import { plural } from '@/features/library/format'
import {
  addFollow,
  deleteFollow,
  deleteSoundCloudCredentials,
  getSoundCloudSettings,
  listFollows,
  setSoundCloudCredentials,
  testSoundCloudCredentials,
  type SoundCloudSettings,
} from '@/features/radio/soundcloud-api'
import { Section } from '@/features/settings/section'

const onError = (e: Error) => toast.error(e.message)

/** Settings › Apps and Services › SoundCloud: the user's own SoundCloud app and the accounts the
 * Mixes Feed follows. */
export function SoundCloudSection() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['soundcloud', 'settings'], queryFn: getSoundCloudSettings })
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  const saved = (s: SoundCloudSettings) => {
    qc.setQueryData(['soundcloud', 'settings'], s)
    void qc.invalidateQueries({ queryKey: ['soundcloud'] })
  }
  const save = useMutation({
    mutationFn: () => setSoundCloudCredentials(clientId.trim(), secret.trim()),
    onSuccess: (s) => {
      saved(s)
      setClientId('')
      setSecret('')
      toast.success('SoundCloud accepted the app’s client ID and secret')
    },
    onError,
  })
  const test = useMutation({
    mutationFn: testSoundCloudCredentials,
    onSuccess: () => toast.success('SoundCloud accepted the client ID and secret'),
    onError,
  })
  const remove = useMutation({ mutationFn: deleteSoundCloudCredentials, onSuccess: saved, onError })

  function onSave(e: FormEvent) {
    e.preventDefault()
    if (clientId.trim() && secret.trim()) save.mutate()
  }

  const s = settings.data
  return (
    <div id="soundcloud">
      <Section
        title="SoundCloud"
        description="The Mixes tab’s Feed shows new uploads of SoundCloud accounts you follow. It needs your own SoundCloud app: register one at soundcloud.com/you/apps and enter its client ID and secret. Krill only reads public uploads and links to them; it never plays or downloads them."
      >
        {s?.configured && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>
              App <span className="font-mono">{s.client_id}</span>, secret ending in{' '}
              <span className="font-mono">{s.secret_last4}</span>.
            </span>
            <Button size="sm" variant="outline" onClick={() => test.mutate()} disabled={test.isPending}>
              {test.isPending ? 'Testing…' : 'Test'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => confirm('Remove the SoundCloud client ID and secret?') && remove.mutate()}
              disabled={remove.isPending}
            >
              Remove
            </Button>
          </div>
        )}
        {s && (
          <form onSubmit={onSave} className="flex max-w-md flex-col gap-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="soundcloud-client-id">{s.configured ? 'New client ID' : 'Client ID'}</Label>
              <Input
                id="soundcloud-client-id"
                autoComplete="off"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="soundcloud-client-secret">Client secret</Label>
              <div className="flex gap-2">
                <Input
                  id="soundcloud-client-secret"
                  type="password"
                  autoComplete="off"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                />
                <Button type="submit" disabled={!clientId.trim() || !secret.trim() || save.isPending}>
                  {save.isPending ? 'Checking…' : 'Save'}
                </Button>
              </div>
            </div>
            <p className="text-[12px] text-muted-foreground">
              Krill checks them with SoundCloud, then stores the secret encrypted on the server. It is never
              shown again.
            </p>
          </form>
        )}
        {s?.configured && (
          <div className="flex max-w-xl flex-col gap-2">
            <h3 className="font-semibold">Followed Accounts</h3>
            <FollowsManager />
          </div>
        )}
      </Section>
    </div>
  )
}

/** Add an account by username or profile address, see who you follow, unfollow. */
export function FollowsManager() {
  const qc = useQueryClient()
  const follows = useQuery({ queryKey: ['soundcloud', 'follows'], queryFn: listFollows })
  const [account, setAccount] = useState('')
  const changed = () => qc.invalidateQueries({ queryKey: ['soundcloud'] })
  const add = useMutation({
    mutationFn: () => addFollow(account.trim()),
    onSuccess: (f) => {
      setAccount('')
      toast.success(`Following ${f.username}. Krill is reading their uploads.`)
      void changed()
    },
    onError,
  })
  const remove = useMutation({
    mutationFn: deleteFollow,
    onSuccess: () => void changed(),
    onError,
  })
  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (account.trim()) add.mutate()
        }}
      >
        <Input
          aria-label="SoundCloud profile address or username"
          placeholder="soundcloud.com/name or a username"
          value={account}
          onChange={(e) => setAccount(e.target.value)}
        />
        <Button type="submit" disabled={!account.trim() || add.isPending}>
          {add.isPending ? 'Finding…' : 'Follow'}
        </Button>
      </form>
      {follows.isError && <p role="alert">{follows.error.message}</p>}
      {follows.data?.length === 0 && (
        <p className="text-[13px] text-muted-foreground">You don’t follow anyone yet.</p>
      )}
      {!!follows.data?.length && (
        <ul aria-label="Followed accounts" className="flex flex-col gap-1">
          {follows.data.map((f) => (
            <li
              key={f.id}
              className="flex items-center gap-3 rounded-lg border-2 border-outline bg-surface-raised p-2"
            >
              {f.avatar_url ? (
                <img
                  src={f.avatar_url}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="size-9 shrink-0 rounded-full border-2 border-outline object-cover"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className="flex size-9 shrink-0 items-center justify-center rounded-full border-2 border-outline text-[12px] font-bold"
                >
                  {initials(f.username)}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{f.username}</p>
                <p className="text-[12px] text-muted-foreground">{plural(f.uploads, 'upload')}</p>
              </div>
              {f.permalink_url && (
                <Button variant="ghost" size="icon-sm" asChild>
                  <a
                    href={f.permalink_url}
                    target="_blank"
                    rel="noreferrer noopener"
                    aria-label={`Open ${f.username} on SoundCloud`}
                    title="Open on SoundCloud"
                  >
                    <ExternalLink aria-hidden="true" />
                  </a>
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Unfollow ${f.username}`}
                title="Unfollow"
                disabled={remove.isPending}
                onClick={() =>
                  confirm(`Unfollow ${f.username}? Their uploads leave the feed; saved mixes stay.`) &&
                  remove.mutate(f.id)
                }
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** The Feed's round button: the followed accounts in a dialog. */
export function FollowsButton({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <>
      <Button
        variant="outline"
        size="icon-sm"
        aria-label="Followed accounts"
        title="Followed accounts"
        onClick={() => onOpenChange(true)}
      >
        <Users aria-hidden="true" />
      </Button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
          <div>
            <DialogTitle>Followed Accounts</DialogTitle>
            <DialogDescription className="mt-1">
              New uploads of these SoundCloud accounts show in the Feed.
            </DialogDescription>
          </div>
          {open && <FollowsManager />}
        </DialogContent>
      </Dialog>
    </>
  )
}
