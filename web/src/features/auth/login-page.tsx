import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Fingerprint } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { Button } from '@/components/ui/button'
import { biometricLogin, useBiometricProfiles } from '@/lib/biometrics'
import { serverUrlStore } from '@/lib/connection'
import { isNative } from '@/lib/platform'

import { ApiError, authStatus, login, openProfile } from './api'
import { AuthScreen } from './auth-screen'
import { FormError, FormField } from './form-field'
import { ServerChip } from './server-chip'

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export function loginErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'Incorrect username, password or PIN.'
    if (err.status === 429) {
      const wait = err.retryAfter
        ? ` Try again in ${Math.ceil(err.retryAfter / 60)} min.`
        : ' Try again later.'
      return `Too many sign-in attempts.${wait}`
    }
  }
  return messageOf(err)
}

/** Sign-in: with a fingerprint or face where this device has been set up for it, as a profile that
 * needs no sign-in, or with a username and a password or PIN (decision 191). When the only profile
 * needs no sign-in this goes straight in, except right after signing out. */
export function LoginPage() {
  const navigate = useNavigate()
  const signedOut = !!(useLocation().state as { signedOut?: boolean } | null)?.signedOut
  const serverUrl = serverUrlStore.use() ?? ''
  const status = useQuery({ queryKey: ['auth-status'], queryFn: authStatus, staleTime: 0 })
  const known = useBiometricProfiles()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function go(signIn: () => Promise<void>, say = messageOf) {
    setError(null)
    setBusy(true)
    try {
      await signIn()
      navigate('/', { replace: true })
    } catch (err) {
      setError(say(err))
    } finally {
      setBusy(false)
    }
  }

  const open = status.data?.open_profiles ?? []
  const straightIn = status.data?.only_profile && !signedOut ? open[0]?.id : undefined
  const tried = useRef(false)
  useEffect(() => {
    if (straightIn === undefined || tried.current) return
    tried.current = true
    void go(() => openProfile(straightIn))
  })

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!username.trim() || !password) {
      setError('Enter your username, and your password or PIN.')
      return
    }
    void go(() => login(username, password), loginErrorMessage)
  }

  const quick = known.length > 0 || open.length > 0
  return (
    <AuthScreen
      strong="Welcome"
      light="Back"
      intro="Sign in to your library."
      aside={<ServerChip url={serverUrl} />}
    >
      <div className="grid gap-5">
        <FormError message={error} />
        {quick && (
          <div className="grid gap-3">
            {known.map((p) => (
              <Button
                key={p.id}
                type="button"
                size="pill"
                className="w-full"
                disabled={busy}
                onClick={() => void go(() => biometricLogin(p))}
              >
                <Fingerprint aria-hidden="true" />
                <span className="truncate">
                  {p.username} with {isNative() ? 'fingerprint or face' : 'biometrics'}
                </span>
              </Button>
            ))}
            {open.map((p) => (
              <Button
                key={p.id}
                type="button"
                variant="outline"
                size="pill"
                className="w-full"
                disabled={busy}
                onClick={() => void go(() => openProfile(p.id))}
              >
                <span className="truncate">Continue as {p.username}</span>
                <ArrowRight aria-hidden="true" />
              </Button>
            ))}
          </div>
        )}
        <form onSubmit={onSubmit} className="grid gap-5" noValidate>
          <FormField
            label="Username"
            name="username"
            autoComplete="username"
            autoCapitalize="off"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
          <FormField
            label="Password or PIN"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <Button
            type="submit"
            size="pill"
            variant={known.length ? 'outline' : 'default'}
            className="mt-1 w-full"
            disabled={busy}
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
      </div>
    </AuthScreen>
  )
}
