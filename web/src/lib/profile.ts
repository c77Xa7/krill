import type { Schemas } from '@krill/api-client'

import { tokenStore } from './connection'
import { createStoredValue } from './store'

export type Me = Schemas['UserOut']

/** Who is signed in on this device, as last heard from the server. Kept after signing out, so the
 * next sign-in can tell whether it is somebody else (decision 191). */
export const profileStore = createStoredValue<Me | null>('krill.profile', null)

// What this profile may do (decision 192). The server decides; these only keep buttons away that it
// would refuse. Until it has said who is signed in, nothing is kept away.
const edits = (me: Me | null) => me?.access !== 'read'
const deletes = (me: Me | null) => !me?.access || me.access === 'delete'
const owns = (me: Me | null) => me?.is_owner !== false

/** Change tags, covers and files. */
export const mayEdit = () => edits(profileStore.get())
export const useMayEdit = () => edits(profileStore.use())
/** Delete music files. */
export const mayDelete = () => deletes(profileStore.get())
export const useMayDelete = () => deletes(profileStore.use())
/** The server's folders, settings, backups and public links are the owner's alone. */
export const isOwner = () => owns(profileStore.get())
export const useIsOwner = () => owns(profileStore.use())

const others = new Set<() => void>()

/** Runs when somebody else signs in than who was here before, or the app goes to another server:
 * nothing of theirs may stay. */
export function onOtherProfile(run: () => void) {
  others.add(run)
  let last = profileStore.get()?.id
  profileStore.subscribe(() => {
    const id = profileStore.get()?.id
    if (last !== undefined && id !== undefined && id !== last) run()
    last = id ?? last
  })
}

/** The app goes to another server. Profiles and tracks are numbered from 1 on each, so whatever is
 * kept by number would there mean somebody and something else. */
export function leaveProfile() {
  others.forEach((run) => run())
  profileStore.set(null)
}

/** Runs on sign-out. */
export function onSignOut(run: () => void) {
  tokenStore.subscribe(() => {
    if (!tokenStore.get()) run()
  })
}
