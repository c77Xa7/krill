import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { serverUrlStore } from '@/lib/connection'

import { ApiError, setupOwner } from './api'
import { AuthScreen } from './auth-screen'
import { FormError, FormField } from './form-field'
import { ServerChip } from './server-chip'

type Errors = Partial<Record<'code' | 'username' | 'password' | 'confirm', string>>

export function validateSetup(code: string, username: string, password: string, confirm: string): Errors {
  const errors: Errors = {}
  if (!code.trim()) errors.code = 'Enter the setup code from the server’s log.'
  if (!/^[A-Za-z0-9_.@-]{1,64}$/.test(username.trim())) {
    errors.username = 'Use letters, numbers and . _ @ - only, up to 64 characters.'
  }
  if (password.length < 8) errors.password = 'Use at least 8 characters.'
  if (confirm !== password) errors.confirm = 'The passwords don’t match.'
  return errors
}

export function SetupPage() {
  const navigate = useNavigate()
  const serverUrl = serverUrlStore.use() ?? ''
  const [code, setCode] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)

  // After a failed submit, move focus to the first field that needs fixing.
  useEffect(() => {
    formRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus()
  }, [errors])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    const found = validateSetup(code, username, password, confirm)
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true)
    try {
      await setupOwner(username, password, code)
      navigate('/', { replace: true })
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        toast('This server already has an owner. Sign in instead.')
        navigate('/login', { replace: true })
        return
      }
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthScreen
      strong="Create"
      light="the Owner Account"
      intro="This account owns the server. Settings, Profiles adds others later. If you forget the password, reset it from the server’s command line."
      step={1}
      aside={<ServerChip url={serverUrl} />}
    >
      <form ref={formRef} onSubmit={onSubmit} className="grid gap-5" noValidate>
        <FormError message={formError} />
        <FormField
          label="Setup code"
          name="setup-code"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          hint="Krill writes it to its log when it starts: run docker compose logs api on the server."
          error={errors.code}
          required
        />
        <FormField
          label="Username"
          name="username"
          autoComplete="username"
          autoCapitalize="off"
          spellCheck={false}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          error={errors.username}
          required
        />
        <FormField
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint="At least 8 characters. A passphrase works well."
          error={errors.password}
          required
        />
        <FormField
          label="Repeat password"
          name="confirm"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          error={errors.confirm}
          required
        />
        <Button type="submit" size="pill" className="mt-1 w-full" disabled={busy}>
          {busy ? 'Creating account…' : 'Create account'}
        </Button>
      </form>
    </AuthScreen>
  )
}
