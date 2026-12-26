import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Section } from '@/features/settings/section'
import {
  createCredential,
  listCredentials,
  revokeCredential,
  type Credential,
  type CredentialKind,
  type NewCredential,
} from '@/features/subsonic/api'
import { serverUrlStore } from '@/lib/connection'

const KIND_LABEL: Record<CredentialKind, string> = { password: 'App password', apikey: 'API key' }
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : 'Never')

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(`${what} copied`)
  } catch {
    toast.error('Could not copy. Select the text and copy it yourself.')
  }
}

/** T8.1: per-device app passwords and OpenSubsonic API keys for Subsonic apps. */
export function SubsonicSection() {
  const qc = useQueryClient()
  const creds = useQuery({ queryKey: ['subsonic-credentials'], queryFn: listCredentials })
  const [name, setName] = useState('')
  const [kind, setKind] = useState<CredentialKind>('password')
  const [created, setCreated] = useState<NewCredential | null>(null)
  const refresh = () => void qc.invalidateQueries({ queryKey: ['subsonic-credentials'] })

  const create = useMutation({
    mutationFn: () => createCredential(name.trim(), kind),
    onSuccess: (c) => {
      setCreated(c)
      setName('')
      refresh()
    },
    onError: (e) => toast.error(e.message),
  })

  function onCreate(e: FormEvent) {
    e.preventDefault()
    if (name.trim()) create.mutate()
  }

  return (
    <div id="subsonic">
      <Section
        title="Subsonic Apps"
        description="Play your library in apps that speak the Subsonic API, such as Symfonium or DSub. Give each device its own app password or API key, so you can revoke one without touching the others. Use HTTPS when the app connects from outside your home network."
      >
        <form onSubmit={onCreate} className="flex max-w-xl flex-wrap items-end gap-2">
          <div className="flex min-w-48 flex-1 flex-col gap-1.5">
            <Label htmlFor="subsonic-name">Device or app name</Label>
            <Input
              id="subsonic-name"
              value={name}
              maxLength={120}
              placeholder="Phone, Symfonium"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="subsonic-kind">Sign in with</Label>
            <Select
              id="subsonic-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as CredentialKind)}
            >
              <option value="password">App password</option>
              <option value="apikey">API key (OpenSubsonic)</option>
            </Select>
          </div>
          <Button type="submit" disabled={!name.trim() || create.isPending}>
            Create
          </Button>
        </form>

        {created && <NewSecret created={created} onDone={() => setCreated(null)} />}

        {creds.data &&
          (creds.data.length ? (
            <ul className="flex max-w-xl flex-col gap-2" aria-label="Subsonic credentials">
              {creds.data.map((c) => (
                <CredentialRow key={c.id} cred={c} onRevoked={refresh} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No Subsonic apps connected yet.</p>
          ))}
      </Section>
    </div>
  )
}

function NewSecret({ created, onDone }: { created: NewCredential; onDone: () => void }) {
  const server = serverUrlStore.get() || window.location.origin
  const isKey = created.credential.kind === 'apikey'
  const secretLabel = KIND_LABEL[created.credential.kind]
  const rows: [string, string][] = [
    ['Server address', server],
    ...(isKey ? [] : ([['Username', created.username]] as [string, string][])),
    [secretLabel, created.secret],
  ]
  return (
    <div
      role="region"
      aria-label={`New ${secretLabel.toLowerCase()} for ${created.credential.name}`}
      className="flex max-w-xl flex-col gap-3 rounded-lg border-2 border-outline bg-surface-raised p-4"
    >
      <p className="text-sm">
        Enter these in the app. The {secretLabel.toLowerCase()} is shown only now; if you lose it, revoke it
        and create a new one.
      </p>
      <dl className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 font-mono break-all">{value}</dd>
            <dd>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Copy ${label.toLowerCase()}`}
                onClick={() => void copy(value, label)}
              >
                <Copy aria-hidden="true" />
              </Button>
            </dd>
          </div>
        ))}
      </dl>
      <div>
        <Button size="sm" variant="outline" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  )
}

function CredentialRow({ cred, onRevoked }: { cred: Credential; onRevoked: () => void }) {
  const [confirming, setConfirming] = useState(false)
  const revoke = useMutation({
    mutationFn: () => revokeCredential(cred.id),
    onSuccess: () => {
      setConfirming(false)
      onRevoked()
      toast.success(`Revoked “${cred.name}”`)
    },
    onError: (e) => toast.error(e.message),
  })
  return (
    <li className="flex items-center gap-3 rounded-lg border-2 border-outline bg-surface-raised p-3">
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{cred.name}</p>
        <p className="font-mono text-[12px] text-muted-foreground">
          {KIND_LABEL[cred.kind]} · created {when(cred.created_at)} · last used {when(cred.last_used_at)}
        </p>
      </div>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`Revoke ${cred.name}`}
        onClick={() => setConfirming(true)}
      >
        <Trash2 aria-hidden="true" />
      </Button>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogTitle>Revoke “{cred.name}”?</DialogTitle>
          <DialogDescription>
            Apps using this {KIND_LABEL[cred.kind].toLowerCase()} stop working at once. This cannot be undone;
            create a new one to connect again.
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline">Keep it</Button>
            </DialogClose>
            <Button variant="destructive" onClick={() => revoke.mutate()} disabled={revoke.isPending}>
              Revoke
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </li>
  )
}
