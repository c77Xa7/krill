import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Fingerprint, KeyRound, Pencil, Trash2, UserPlus } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import type { Schemas } from '@krill/api-client'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Select } from '@/components/ui/select'
import { call, deleteMyProfile } from '@/features/auth/api'
import { FormError, FormField } from '@/features/auth/form-field'
import {
  SIGN_IN,
  SignInFields,
  emptySignIn,
  signInBody,
  signInProblem,
  useBiometricsProblem,
  type SignIn,
  type SignInValues,
} from '@/features/auth/sign-in-fields'
import { Section } from '@/features/settings/section'
import { BIOMETRICS, addBiometrics, forgetBiometrics, useBiometricProfiles } from '@/lib/biometrics'
import { getClient } from '@/lib/connection'
import { profileStore } from '@/lib/profile'
import { toast } from '@/lib/toast'

type Profile = Schemas['ProfileOut']
type Access = Profile['access']

const KEY = ['profiles']
const listProfiles = () => call(getClient().GET('/api/profiles'))
const changeProfile = (id: number, body: Schemas['ProfileChange']) =>
  call(getClient().PATCH('/api/profiles/{user_id}', { params: { path: { user_id: id } }, body }))
const useProfiles = () => useQuery({ queryKey: KEY, queryFn: listProfiles })
const date = (s: string | null | undefined) => (s ? new Date(s).toLocaleDateString() : 'never')

function useRefresh() {
  const qc = useQueryClient()
  return () => {
    for (const key of [KEY, ['me']]) void qc.invalidateQueries({ queryKey: key })
  }
}

/** Biometrics for a profile that was just saved: the profile stays as it is when they fail. */
async function alsoBiometrics(p: Profile) {
  try {
    await addBiometrics(p)
  } catch (e) {
    toast.error(`Biometrics are not on: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/** Settings → Profiles and Sign-In: how the signed-in profile signs in (decision 191). */
export function SignInSection() {
  const me = profileStore.use()
  const profiles = useProfiles()
  const mine = profiles.data?.find((p) => p.id === me?.id)
  const [changing, setChanging] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  return (
    <Section
      title="Your Sign-In"
      description="How you get into Krill: with a password, with a PIN of 4 digits or, if you are the owner, without a sign-in. Biometrics can take the place of the password or PIN on each device where you turn them on."
    >
      {profiles.isError && <p className="text-destructive">{profiles.error.message}</p>}
      {mine && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1">
              <span className="font-semibold">{mine.username}</span>
              <span className="block text-sm text-muted-foreground">{SIGN_IN[mine.sign_in]}</span>
            </p>
            {me?.is_owner && (
              <Button variant="outline" onClick={() => setRenaming(true)}>
                <Pencil aria-hidden="true" /> Change username
              </Button>
            )}
            <Button variant="outline" onClick={() => setChanging(true)}>
              <KeyRound aria-hidden="true" /> Change sign-in
            </Button>
          </div>
          {mine.sign_in !== 'none' && <Biometrics profile={mine} />}
          <div>
            <Button variant="outline" onClick={() => setDeleting(true)}>
              <Trash2 aria-hidden="true" /> Delete my profile
            </Button>
          </div>
        </>
      )}
      {mine && renaming && <RenameDialog profile={mine} onClose={() => setRenaming(false)} />}
      {mine && changing && <SignInDialog profile={mine} own onClose={() => setChanging(false)} />}
      {mine && deleting && (
        <DeleteDialog profile={mine} all={profiles.data ?? []} onClose={() => setDeleting(false)} />
      )}
    </Section>
  )
}

/** Deleting the signed-in profile (decision 223). An owner hands the server over, or is the last. */
function DeleteDialog({ profile, all, onClose }: { profile: Profile; all: Profile[]; onClose: () => void }) {
  const navigate = useNavigate()
  const id = useId()
  const [current, setCurrent] = useState('')
  const [heir, setHeir] = useState('')
  const [error, setError] = useState<string | null>(null)
  const others = all.filter((p) => p.id !== profile.id)
  const heirs = others.filter((p) => p.sign_in !== 'none')
  const handsOver = profile.is_owner && others.length > 0
  const last = profile.is_owner && others.length === 0
  const asks = profile.sign_in !== 'none'
  const remove = useMutation({
    mutationFn: () => deleteMyProfile(asks ? current : null, handsOver ? Number(heir) : null),
    onSuccess: () => {
      forgetBiometrics(profile.id)
      toast.success('Your profile is deleted')
      navigate(last ? '/setup' : '/login', { replace: true, state: { signedOut: true } })
    },
    onError: (e) => setError(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const problem =
      handsOver && !heir
        ? 'Choose who becomes the owner.'
        : asks && !current
          ? `Enter your ${profile.sign_in === 'pin' ? 'PIN' : 'password'}.`
          : null
    setError(problem)
    if (!problem) remove.mutate()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>Delete My Profile</DialogTitle>
        <DialogDescription>
          Deletes “{profile.username}” from this server, with its playlists, ratings, history, stations, mixes
          and chats. This can’t be undone.
        </DialogDescription>
        <form onSubmit={onSubmit} className="grid gap-4" noValidate>
          <ul className="grid list-disc gap-1 pl-5 text-sm">
            <li>Music files stay as they are, with any tags and ratings saved in them.</li>
            <li>Downloads in the Android app are removed from this device.</li>
            <li>Backups of the server made before now still hold the profile.</li>
            {last && (
              <li>
                You’re the only one here. The library and the server’s settings stay, and the next person to
                open Krill needs the setup code from the server’s log.
              </li>
            )}
          </ul>
          <FormError message={error} />
          {handsOver && (
            <div className="grid gap-1.5 text-sm">
              <label htmlFor={id} className="font-medium">
                New owner
              </label>
              <Select
                id={id}
                value={heir}
                aria-describedby={`${id}-what`}
                onChange={(e) => setHeir(e.target.value)}
              >
                <option value="">Choose a profile</option>
                {heirs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.username}
                  </option>
                ))}
              </Select>
              <p id={`${id}-what`} className="text-muted-foreground">
                {heirs.length > 0
                  ? 'They get the server’s folders, settings and backups, and may do everything.'
                  : 'The owner needs a password or PIN. Give one of the other profiles a sign-in first.'}
              </p>
            </div>
          )}
          {asks && (
            <FormField
              label={profile.sign_in === 'pin' ? 'Current PIN' : 'Current password'}
              type="password"
              autoComplete="current-password"
              inputMode={profile.sign_in === 'pin' ? 'numeric' : undefined}
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          )}
          <DialogButtons
            label={remove.isPending ? 'Deleting…' : 'Delete my profile'}
            busy={remove.isPending}
            destructive
          />
        </form>
      </DialogContent>
    </Dialog>
  )
}

function Biometrics({ profile }: { profile: Profile }) {
  const refresh = useRefresh()
  const problem = useBiometricsProblem()
  const here = useBiometricProfiles().some((p) => p.profileId === profile.id)
  const add = useMutation({
    mutationFn: () => addBiometrics(profile),
    onSuccess: () => toast.success('Biometrics are on for this device'),
    onError: (e) => toast.error(e.message),
    onSettled: refresh,
  })
  const remove = useMutation({
    mutationFn: (key: number) =>
      call(
        getClient().DELETE('/api/profiles/{user_id}/biometrics/{key_id}', {
          params: { path: { user_id: profile.id, key_id: key } },
        }),
      ),
    onError: (e) => toast.error(e.message),
    onSettled: refresh,
  })
  return (
    <div className="grid gap-3">
      {!here && (
        <div>
          <Button
            variant="outline"
            disabled={problem !== null || add.isPending}
            onClick={() => add.mutate()}
            aria-describedby="biometrics-note"
          >
            <Fingerprint aria-hidden="true" /> Use biometrics on this device
          </Button>
          <p id="biometrics-note" className="mt-2 text-sm text-muted-foreground">
            {problem ?? `Sign in with ${BIOMETRICS}. It never leaves this device.`}
          </p>
        </div>
      )}
      {profile.biometrics.length > 0 && (
        <ul aria-label="Devices with biometrics" className="flex flex-col gap-2">
          {profile.biometrics.map((b) => (
            <li
              key={b.id}
              className="flex items-center gap-3 rounded-lg border-2 border-outline bg-surface-raised p-3"
            >
              <Fingerprint className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <p className="min-w-0 flex-1 text-sm">
                <span className="block truncate font-semibold">{b.name}</span>
                <span className="text-muted-foreground">
                  Added {date(b.created_at)}, last used {date(b.last_used_at)}
                </span>
              </p>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove biometrics of ${b.name}`}
                disabled={remove.isPending}
                onClick={() => remove.mutate(b.id)}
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

function SignInDialog({ profile, own, onClose }: { profile: Profile; own?: boolean; onClose: () => void }) {
  const refresh = useRefresh()
  const [value, setValue] = useState<SignInValues>(() => emptySignIn(profile.sign_in as SignIn))
  const [current, setCurrent] = useState('')
  const [error, setError] = useState<string | null>(null)
  const asks = own && profile.sign_in !== 'none'
  const save = useMutation({
    mutationFn: async () => {
      const saved = await call(
        getClient().PUT('/api/profiles/{user_id}/sign-in', {
          params: { path: { user_id: profile.id } },
          body: { ...signInBody(value), current: asks ? current : null },
        }),
      )
      forgetBiometrics(profile.id) // the server forgot them too
      if (value.biometrics && value.signIn !== 'none') await alsoBiometrics(saved)
    },
    onSuccess: () => {
      toast.success('Sign-in changed')
      refresh()
      onClose()
    },
    onError: (e) => setError(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const problem = signInProblem(value)
    setError(problem)
    if (!problem) save.mutate()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>{own ? 'Change Sign-In' : `Sign-In of ${profile.username}`}</DialogTitle>
        <DialogDescription>
          Signs {own ? 'your' : 'their'} other devices out and turns their biometrics off, so nobody stays in
          who knew the old way.
        </DialogDescription>
        <form onSubmit={onSubmit} className="grid gap-4" noValidate>
          <FormError message={error} />
          {asks && (
            <FormField
              label={profile.sign_in === 'pin' ? 'Current PIN' : 'Current password'}
              type="password"
              autoComplete="current-password"
              inputMode={profile.sign_in === 'pin' ? 'numeric' : undefined}
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          )}
          <SignInFields
            value={value}
            onChange={setValue}
            mayOpen={profileStore.get()?.is_owner ?? false}
            access={profile.access}
          />
          <DialogButtons label={save.isPending ? 'Saving…' : 'Save'} busy={save.isPending} />
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DialogButtons({
  label,
  busy,
  destructive,
}: {
  label: string
  busy: boolean
  destructive?: boolean
}) {
  return (
    <div className="flex justify-end gap-2">
      <DialogClose asChild>
        <Button type="button" variant="outline">
          Cancel
        </Button>
      </DialogClose>
      <Button type="submit" variant={destructive ? 'destructive' : undefined} disabled={busy}>
        {label}
      </Button>
    </div>
  )
}

const ACCESS: Record<Access, { label: string; what: string }> = {
  read: {
    label: 'Read only',
    what: 'Plays everything, and keeps playlists, ratings, stations, mixes and chats of its own.',
  },
  edit: {
    label: 'Read and edit',
    what: 'Also changes tags, covers and pictures, organises, converts and rescans, and undoes its own changes.',
  },
  delete: { label: 'Read, edit and delete', what: 'Also deletes music files and empties the trash.' },
}

/** What a profile may do with music files (decision 192). */
function AccessField({ value, onChange }: { value: Access; onChange: (a: Access) => void }) {
  const id = useId()
  return (
    <div className="grid gap-1.5 text-sm">
      <label htmlFor={id} className="font-medium">
        Permissions
      </label>
      <Select
        id={id}
        value={value}
        aria-describedby={`${id}-what`}
        onChange={(e) => onChange(e.target.value as Access)}
      >
        {(Object.keys(ACCESS) as Access[]).map((a) => (
          <option key={a} value={a}>
            {ACCESS[a].label}
          </option>
        ))}
      </Select>
      <p id={`${id}-what`} className="text-muted-foreground">
        {ACCESS[value].what}
      </p>
    </div>
  )
}

const usernameProblem = (name: string) =>
  /^[A-Za-z0-9_.@-]{1,64}$/.test(name)
    ? null
    : 'Use letters, numbers and . _ @ - only for the username, up to 64 characters.'

/** The owner's own username. */
function RenameDialog({ profile, onClose }: { profile: Profile; onClose: () => void }) {
  const [username, setUsername] = useState(profile.username)
  const [error, setError] = useState<string | null>(null)
  const refresh = useRefresh()
  const save = useMutation({
    mutationFn: () => changeProfile(profile.id, { username: username.trim() }),
    onSuccess: (p) => {
      const me = profileStore.get()
      if (me?.id === p.id) profileStore.set({ ...me, username: p.username })
      toast.success(`Your username is now ${p.username}`)
      refresh()
      onClose()
    },
    onError: (e) => setError(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const problem = usernameProblem(username.trim())
    setError(problem)
    if (!problem) save.mutate()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>Change Username</DialogTitle>
        <DialogDescription>
          Sign in with the new name from now on, in Subsonic apps too. Your devices stay signed in, and your
          password or PIN stays the same.
        </DialogDescription>
        <form onSubmit={onSubmit} className="grid gap-4" noValidate>
          <FormError message={error} />
          <FormField
            label="Username"
            autoComplete="username"
            autoCapitalize="off"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <DialogButtons label={save.isPending ? 'Saving…' : 'Save'} busy={save.isPending} />
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Everyone who uses this server. Only the owner sees it. */
export function ProfilesSection() {
  const me = profileStore.use()
  const refresh = useRefresh()
  const profiles = useProfiles()
  const [adding, setAdding] = useState(false)
  const [changing, setChanging] = useState<Profile | null>(null)
  const change = useMutation({
    mutationFn: ({ id, access }: { id: number; access: Access }) => changeProfile(id, { access }),
    onError: (e) => toast.error(e.message),
    onSettled: refresh,
  })
  const remove = useMutation({
    mutationFn: async (p: Profile) => {
      if (
        !confirm(
          `Remove “${p.username}”? Their playlists, ratings, history, stations, mixes and chats are deleted for good. Music files are not touched.`,
        )
      )
        return
      await call(getClient().DELETE('/api/profiles/{user_id}', { params: { path: { user_id: p.id } } }))
      forgetBiometrics(p.id)
      toast.success(`Removed ${p.username}`)
    },
    onError: (e) => toast.error(e.message),
    onSettled: refresh,
  })
  if (!me?.is_owner) return null
  return (
    <Section
      title="Profiles"
      description="A profile for everyone who uses this server, each with their own sign-in, playlists, ratings, history, queue and look. They all play the same library, and you choose what each may do with the files. The server’s folders, settings and backups stay yours alone. Their ratings stay in Krill; only yours are written to files."
    >
      <ul aria-label="Profiles" className="flex flex-col gap-2">
        {profiles.data?.map((p) => (
          <li key={p.id} className="grid gap-3 rounded-lg border-2 border-outline bg-surface-raised p-3">
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1">
                <span className="flex items-center gap-2 font-semibold">
                  <span className="truncate">{p.username}</span>
                  {p.is_owner && <Badge>Owner</Badge>}
                </span>
                <span className="block text-sm text-muted-foreground">
                  {SIGN_IN[p.sign_in]}
                  {p.biometrics.length > 0 && ', biometrics'}
                </span>
              </p>
              {!p.is_owner && (
                <>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Change sign-in of ${p.username}`}
                    title="Change sign-in"
                    onClick={() => setChanging(p)}
                  >
                    <KeyRound aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${p.username}`}
                    title="Remove"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(p)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </>
              )}
            </div>
            {!p.is_owner && (
              <AccessField value={p.access} onChange={(access) => change.mutate({ id: p.id, access })} />
            )}
          </li>
        ))}
      </ul>
      <div>
        <Button variant="outline" onClick={() => setAdding(true)}>
          <UserPlus aria-hidden="true" /> Add profile
        </Button>
      </div>
      {adding && <AddDialog onClose={() => setAdding(false)} />}
      {changing && <SignInDialog profile={changing} onClose={() => setChanging(null)} />}
    </Section>
  )
}

function AddDialog({ onClose }: { onClose: () => void }) {
  const refresh = useRefresh()
  const [username, setUsername] = useState('')
  const [access, setAccess] = useState<Access>('read')
  const [value, setValue] = useState(() => emptySignIn())
  const [error, setError] = useState<string | null>(null)
  const add = useMutation({
    mutationFn: async () => {
      const made = await call(
        getClient().POST('/api/profiles', {
          body: { username: username.trim(), access, ...signInBody(value) },
        }),
      )
      if (value.biometrics && value.signIn !== 'none') await alsoBiometrics(made)
      return made
    },
    onSuccess: (p) => {
      toast.success(`Added ${p.username}`)
      refresh()
      onClose()
    },
    onError: (e) => setError(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const problem = usernameProblem(username.trim()) ?? signInProblem(value)
    setError(problem)
    if (!problem) add.mutate()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>Add Profile</DialogTitle>
        <DialogDescription>
          They sign in at this server’s address, in a browser or in the Android, Windows and Linux apps.
        </DialogDescription>
        <form onSubmit={onSubmit} className="grid gap-4" noValidate>
          <FormError message={error} />
          <FormField
            label="Username"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <SignInFields value={value} onChange={setValue} mayOpen access={access} />
          <AccessField value={access} onChange={setAccess} />
          <DialogButtons label={add.isPending ? 'Adding…' : 'Add profile'} busy={add.isPending} />
        </form>
      </DialogContent>
    </Dialog>
  )
}
