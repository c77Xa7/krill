import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'

import { Button } from '@/components/ui/button'
import {
  accessKeyStore,
  isInsecure,
  isLocal,
  LOCAL,
  normaliseServerUrl,
  pageIsHttp,
  parseAccessKey,
  serverUrlStore,
} from '@/lib/connection'
import { desktop } from '@/lib/desktop'
import { isAppShell, isDesktop, isNative } from '@/lib/platform'

import { useAccessLogin } from './access-login'
import { connect, goLocal, OtherServerError } from './api'
import { AuthScreen } from './auth-screen'
import { FormField } from './form-field'

async function wantsAccess(url: string): Promise<boolean> {
  try {
    return await desktop.accessNeeded(normaliseServerUrl(url))
  } catch {
    return false
  }
}

export function ConnectPage() {
  const navigate = useNavigate()
  // An app's own page is inside it (http://tauri.localhost), so its address is no server's.
  const [url, setUrl] = useState(() =>
    isLocal() ? '' : (serverUrlStore.get() ?? (isAppShell() ? '' : window.location.origin)),
  )
  const [keyId, setKeyId] = useState(() => accessKeyStore.get()?.id ?? '')
  const [keySecret, setKeySecret] = useState(() => accessKeyStore.get()?.secret ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The native apps reach an http:// server only after this warning is accepted (PROJECT.md 4.1).
  const [accepted, setAccepted] = useState<string | null>(null)
  // The Windows app logs in to Cloudflare Access in the default browser: the address that wants it.
  const [behindAccess, setBehindAccess] = useState<string | null>(null)
  const access = useAccessLogin()
  // Another server than the phone's downloads are from: that address, and what would go.
  const [leaving, setLeaving] = useState<{ url: string; kept: string } | null>(null)
  const leaves = leaving?.url === url

  let insecure: boolean
  try {
    // The page-wide banner already covers an HTTP page; warn here only for an HTTP server from HTTPS
    // (or from the Windows app's local page).
    insecure = !pageIsHttp() && isInsecure(normaliseServerUrl(url))
  } catch {
    insecure = false
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (behindAccess && behindAccess === url && !(await access.login(normaliseServerUrl(url)))) return
    if (insecure && accepted !== url) {
      setAccepted(url)
      return
    }
    setBusy(true)
    try {
      const status = await connect(url, parseAccessKey(keyId, keySecret), leaves)
      navigate(status.setup_required ? '/setup' : '/login', { replace: true })
    } catch (err) {
      if (err instanceof OtherServerError) setLeaving({ url, kept: err.message })
      else if (isDesktop() && (await wantsAccess(url))) setBehindAccess(url)
      else setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function withoutServer() {
    setError(null)
    if (!isLocal())
      try {
        await goLocal(leaving?.url === LOCAL)
      } catch (err) {
        if (err instanceof OtherServerError) setLeaving({ url: LOCAL, kept: err.message })
        else setError(err instanceof Error ? err.message : String(err))
        return
      }
    navigate('/', { replace: true })
  }

  return (
    <AuthScreen
      strong="Connect"
      light="to Your Server"
      intro="Enter the address you use to reach Krill."
      step={0}
    >
      <form onSubmit={onSubmit} className="grid gap-5" noValidate>
        <FormField
          label="Server address"
          name="server"
          type="url"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="off"
          spellCheck={false}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          className="font-mono text-[14px]"
          hint={
            insecure
              ? 'Plain HTTP: your password and music travel unencrypted. HTTPS is recommended.'
              : 'For example https://krill.your-tailnet.ts.net'
          }
          error={error ?? access.error ?? undefined}
          readOnly={access.waiting}
          required
        />
        {isNative() && (
          <details className="rounded-lg border-2 border-outline p-3" open={accessKeyStore.get() !== null}>
            <summary className="cursor-pointer text-[13px] font-semibold">Cloudflare Access key</summary>
            <div className="mt-3 grid gap-4">
              <p className="text-[13px] text-muted-foreground">
                Only for a server behind a Cloudflare Access login: a service token that lets this app
                through. It is stored encrypted on this phone.
              </p>
              <FormField
                label="Client ID"
                name="access-id"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                value={keyId}
                onChange={(e) => setKeyId(e.target.value)}
                className="font-mono text-[14px]"
              />
              <FormField
                label="Client Secret"
                name="access-secret"
                type="password"
                autoComplete="off"
                value={keySecret}
                onChange={(e) => setKeySecret(e.target.value)}
              />
            </div>
          </details>
        )}
        {insecure && accepted === url && (
          <p
            role="alert"
            className="rounded-lg border-2 border-outline bg-warning px-3 py-2 text-[13px] font-medium text-warning-foreground"
          >
            <strong className="font-semibold">Insecure connection.</strong> Anyone on the network can read
            your password, your token and your music. Use HTTPS unless this is a network you trust.
          </p>
        )}
        {leaves && (
          <p
            role="alert"
            className="rounded-lg border-2 border-outline bg-warning px-3 py-2 text-[13px] font-medium text-warning-foreground"
          >
            <strong className="font-semibold">This is another Krill server.</strong> This phone still has{' '}
            {leaving.kept} from the old one. Connecting removes them from this phone. The music on the old
            server stays as it is.
          </p>
        )}
        {behindAccess === url && (
          <p role="status" className="rounded-lg border-2 border-outline px-3 py-2 text-[13px]">
            {access.waiting
              ? 'Log in on the page that opened in your browser. Krill goes on by itself after that.'
              : 'This server is behind a Cloudflare Access login. You log in once in your browser, and Krill uses that login.'}
          </p>
        )}
        <Button type="submit" size="pill" className="w-full" disabled={busy || access.waiting}>
          {access.waiting
            ? 'Waiting for your browser…'
            : busy
              ? 'Connecting…'
              : behindAccess === url
                ? 'Log in with your browser'
                : leaves
                  ? 'Remove and connect'
                  : insecure && accepted === url
                    ? 'Connect anyway over HTTP'
                    : 'Continue'}
        </Button>
        {access.waiting && (
          <Button type="button" variant="ghost" onClick={access.cancel}>
            Cancel
          </Button>
        )}
      </form>
      {isAppShell() && (
        <section aria-labelledby="no-server" className="mt-6 grid gap-3 border-t-2 border-outline pt-5">
          <h2 id="no-server" className="text-base font-bold">
            No server?
          </h2>
          <p className="text-[13px] text-muted-foreground">
            Radio, mixes and new releases work without one. They stay on this device, and you can connect a
            server later.
          </p>
          {leaving?.url === LOCAL && (
            <p
              role="alert"
              className="rounded-lg border-2 border-outline bg-warning px-3 py-2 text-[13px] font-medium text-warning-foreground"
            >
              This phone still has {leaving.kept} from your server. Going on removes them from this phone. The
              music on the server stays as it is.
            </p>
          )}
          <Button type="button" variant="outline" size="pill" onClick={() => void withoutServer()}>
            {isLocal()
              ? 'Back to Krill'
              : leaving?.url === LOCAL
                ? 'Remove and go on'
                : 'Go on without a server'}
          </Button>
        </section>
      )}
    </AuthScreen>
  )
}
