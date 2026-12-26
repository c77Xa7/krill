import { TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Segmented } from '@/components/ui/segmented'
import { BIOMETRICS, biometricsProblem } from '@/lib/biometrics'
import type { Me } from '@/lib/profile'

import { FormField } from './form-field'

export type SignIn = 'none' | 'pin' | 'password'

export const SIGN_IN: Record<SignIn, string> = {
  password: 'Username and password',
  pin: 'Username and PIN',
  none: 'No sign-in',
}

export interface SignInValues {
  signIn: SignIn
  secret: string
  repeat: string
  /** The risk of no sign-in has been read. */
  accepted: boolean
  biometrics: boolean
}

export const emptySignIn = (signIn: SignIn = 'password'): SignInValues => ({
  signIn,
  secret: '',
  repeat: '',
  accepted: false,
  biometrics: false,
})

/** What still needs fixing, or null. */
export function signInProblem(v: SignInValues): string | null {
  if (v.signIn === 'none') return v.accepted ? null : 'Tick the box to say you understand the risk.'
  if (v.signIn === 'pin' && !/^[0-9]{4}$/.test(v.secret)) return 'A PIN has 4 digits.'
  if (v.signIn === 'password' && v.secret.length < 8) return 'Use at least 8 characters for the password.'
  if (v.secret !== v.repeat)
    return v.signIn === 'pin' ? 'The PINs don’t match.' : 'The passwords don’t match.'
  return null
}

export const signInBody = (v: SignInValues) => ({
  sign_in: v.signIn,
  secret: v.signIn === 'none' ? null : v.secret,
})

/** Why this device has no biometrics, undefined while asking, null when it has. */
export function useBiometricsProblem(): string | null | undefined {
  const [problem, setProblem] = useState<string | null>()
  useEffect(() => {
    let on = true
    void biometricsProblem()
      .catch(() => 'This device cannot do that.')
      .then((p) => on && setProblem(p))
    return () => {
      on = false
    }
  }, [])
  return problem
}

const RISK: Record<Me['access'], string> = {
  read: 'play and download',
  edit: 'play, download and change',
  delete: 'play, download, change and delete',
}

/** How a profile signs in: password, PIN of 4 digits or not at all, with biometrics on this device
 * for the first two. */
export function SignInFields({
  value,
  onChange,
  mayOpen,
  access,
}: {
  value: SignInValues
  onChange: (v: SignInValues) => void
  /** Only the owner may do without a sign-in. */
  mayOpen: boolean
  /** What the profile may do with files: worse when anyone can use it. */
  access: Me['access']
}) {
  const problem = useBiometricsProblem()
  const set = (patch: Partial<SignInValues>) => onChange({ ...value, ...patch })
  const pin = value.signIn === 'pin'
  const digits = (text: string) => (pin ? text.replace(/\D/g, '').slice(0, 4) : text)
  const secret = {
    type: 'password',
    autoComplete: 'new-password',
    inputMode: pin ? ('numeric' as const) : undefined,
  }
  const what = pin ? 'PIN' : 'password'
  return (
    <div className="grid gap-4">
      <Segmented
        label="Sign-in"
        value={value.signIn}
        onChange={(signIn) => onChange({ ...emptySignIn(signIn), biometrics: value.biometrics })}
        options={[
          { value: 'password', label: 'Password' },
          { value: 'pin', label: 'PIN' },
          ...(mayOpen ? [{ value: 'none' as const, label: 'No sign-in' }] : []),
        ]}
        className="justify-self-start"
      />
      {value.signIn === 'none' ? (
        <div
          role="note"
          className="grid gap-3 rounded-lg border-2 border-outline bg-warning p-3 text-[13px] text-warning-foreground"
        >
          <p className="flex gap-2">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              <strong>Anyone who can reach this server gets in without being asked.</strong> If it has a
              public address (a domain, a tunnel or a forwarded port), that is everyone on the internet. They
              could {RISK[access]} your music. Use this only on a home network you trust, or behind another
              sign-in such as Cloudflare Access.
            </span>
          </p>
          <label className="flex items-start gap-2 font-semibold">
            <input
              type="checkbox"
              checked={value.accepted}
              onChange={(e) => set({ accepted: e.target.checked })}
              className="mt-0.5 size-4 shrink-0 accent-[var(--krill-accent)]"
            />
            I understand the risk
          </label>
        </div>
      ) : (
        <>
          <FormField
            {...secret}
            label={`New ${what}`}
            value={value.secret}
            onChange={(e) => set({ secret: digits(e.target.value) })}
            hint={
              pin
                ? '4 digits. Easier to guess than a password, so after 5 wrong tries Krill waits 15 minutes, then longer each time.'
                : 'At least 8 characters. A passphrase works well.'
            }
          />
          <FormField
            {...secret}
            label={`Repeat ${what}`}
            value={value.repeat}
            onChange={(e) => set({ repeat: digits(e.target.value) })}
          />
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={value.biometrics && problem === null}
              disabled={problem !== null}
              onChange={(e) => set({ biometrics: e.target.checked })}
              className="mt-0.5 size-4 shrink-0 accent-[var(--krill-accent)]"
            />
            <span>
              <span className="font-medium">Also use biometrics on this device</span>
              <span className="block text-muted-foreground">
                {problem ?? `Sign in with ${BIOMETRICS} instead of the ${what}. It never leaves this device.`}
              </span>
            </span>
          </label>
        </>
      )}
    </div>
  )
}
