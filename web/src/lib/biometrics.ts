/**
 * Signing in with a fingerprint or face (decision 191). The device makes a key of its own that it
 * only uses once it has recognised its user; the server keeps the public half. In a browser and the
 * Windows app that is WebAuthn (Windows Hello, Touch ID); web views on Android have none, so there
 * the native plugin does it.
 */
import { ApiError, call, deviceName, enter } from '@/features/auth/api'

import { getClient, serverUrlStore } from './connection'
import { KrillPlayer, desktopSystem, isDesktop, isNative } from './platform'
import { profileStore } from './profile'
import { createStoredValue } from './store'

/** A profile this device can sign in to. */
export interface BiometricProfile {
  server: string
  profileId: number
  username: string
  /** The key's name, on the device and on the server. */
  id: string
}

const saved = createStoredValue<BiometricProfile[]>('krill.biometrics', [])
const here = (p: BiometricProfile) => p.server === serverUrlStore.get()

// The sign-in page's button says the name: the new one after the owner changed it.
profileStore.subscribe(() => {
  const me = profileStore.get()
  const old = (p: BiometricProfile) => here(p) && p.profileId === me?.id && p.username !== me.username
  if (me && saved.get().some(old))
    saved.set(saved.get().map((p) => (old(p) ? { ...p, username: me.username } : p)))
})

export const useBiometricProfiles = () => saved.use().filter(here)
export const hasBiometrics = (profileId: number) =>
  saved.get().some((p) => here(p) && p.profileId === profileId)

/** What to call it on this device. */
export const BIOMETRICS = isNative() ? 'fingerprint or face' : 'Windows Hello, Touch ID or fingerprint'

/** Why this device cannot do it, or null when it can. */
export async function biometricsProblem(): Promise<string | null> {
  if (isNative()) {
    const { problem } = await KrillPlayer.biometricStatus()
    return problem
  }
  if (!window.isSecureContext)
    return 'Browsers allow this only over HTTPS. Open Krill at its https:// address.'
  if (/^[\d.]+$|:/.test(window.location.hostname))
    return 'Browsers allow this only at a name, not at a numeric address.'
  const ready =
    'PublicKeyCredential' in window &&
    (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false))
  if (ready) return null
  return isDesktop() && desktopSystem() === 'Windows'
    ? 'Set up Windows Hello first, in Windows Settings under Accounts, Sign-in options.'
    : isDesktop()
      ? 'Not in the Linux app: it cannot use fingerprints or passkeys.'
      : 'This browser or device has no fingerprint, face or PIN unlock set up.'
}

const encode = (data: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(data)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')

function decode(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

/** The user closed the device's own dialog, or it did not know them. */
export class NotRecognised extends Error {
  constructor() {
    super('That didn’t work. Try again, or use your password or PIN.')
  }
}

const refused = (e: unknown): never => {
  if (e instanceof DOMException) throw new NotRecognised()
  throw e
}

function browserName(): string {
  const ua = navigator.userAgent
  const name = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : 'Browser'
  const on = /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : null
  return on ? `${name} on ${on}` : name
}

async function makeKey(username: string): Promise<{ id: string; publicKey: string; rpId: string | null }> {
  if (isNative()) {
    const id = encode(crypto.getRandomValues(new Uint8Array(24)))
    const { publicKey } = await KrillPlayer.biometricCreate({ id })
    return { id, publicKey, rpId: null }
  }
  const rpId = window.location.hostname
  const made = (await navigator.credentials
    .create({
      publicKey: {
        rp: { id: rpId, name: 'Krill' },
        user: { id: crypto.getRandomValues(new Uint8Array(32)), name: username, displayName: username },
        // Nothing is attested, so there is nothing for the server to check against this one.
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' },
      },
    })
    .catch(refused)) as PublicKeyCredential | null
  const key = (made?.response as AuthenticatorAttestationResponse | undefined)?.getPublicKey()
  if (!made || !key) throw new Error('This browser cannot give Krill a key it can use.')
  return { id: encode(made.rawId), publicKey: encode(key), rpId }
}

/** Lets the fingerprint or face this device knows sign in to a profile from now on. */
export async function addBiometrics(profile: { id: number; username: string }) {
  const key = await makeKey(profile.username)
  await call(
    getClient().POST('/api/profiles/{user_id}/biometrics', {
      params: { path: { user_id: profile.id } },
      body: {
        credential_id: key.id,
        public_key: key.publicKey,
        rp_id: key.rpId,
        name: deviceName() ?? browserName(),
      },
    }),
  )
  forgetBiometrics(profile.id)
  const server = serverUrlStore.get() ?? ''
  saved.set([...saved.get(), { server, profileId: profile.id, username: profile.username, id: key.id }])
}

/** Forgets this device's key for a profile. The server has its own list (Settings, Profiles). */
export function forgetBiometrics(profileId: number) {
  const gone = saved.get().filter((p) => here(p) && p.profileId === profileId)
  if (!gone.length) return
  if (isNative()) for (const { id } of gone) void KrillPlayer.biometricDelete({ id }).catch(() => undefined)
  saved.set(saved.get().filter((p) => !gone.includes(p)))
}

async function sign(id: string, challenge: string) {
  if (isNative()) return KrillPlayer.biometricSign({ id, challenge })
  const got = (await navigator.credentials
    .get({
      publicKey: {
        rpId: window.location.hostname,
        challenge: new TextEncoder().encode(challenge),
        allowCredentials: [{ type: 'public-key', id: decode(id), transports: ['internal'] }],
        userVerification: 'required',
      },
    })
    .catch(refused)) as PublicKeyCredential | null
  if (!got) throw new NotRecognised()
  const r = got.response as AuthenticatorAssertionResponse
  return {
    signature: encode(r.signature),
    client_data: encode(r.clientDataJSON),
    authenticator_data: encode(r.authenticatorData),
  }
}

export async function biometricLogin(p: BiometricProfile) {
  const { challenge } = await call(getClient().POST('/api/auth/biometrics/challenge'))
  const signed = await sign(p.id, challenge)
  try {
    const { token } = await call(
      getClient().POST('/api/auth/biometrics/login', { body: { credential_id: p.id, challenge, ...signed } }),
    )
    await enter(token)
  } catch (e) {
    // The server forgot this device: a new password or PIN, or it was removed in Settings.
    if (e instanceof ApiError && e.status === 401) forgetBiometrics(p.profileId)
    throw e
  }
}
