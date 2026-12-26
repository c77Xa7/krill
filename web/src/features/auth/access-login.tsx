import { useQueryClient } from '@tanstack/react-query'
import { KeyRound } from 'lucide-react'
import { useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { serverUrlStore } from '@/lib/connection'
import { accessEnded, accessLogin } from '@/lib/desktop'

/** The Windows app's Cloudflare Access login, which happens in the default browser. */
export function useAccessLogin() {
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = useRef(0) // a cancelled login still answers, up to a minute later
  return {
    waiting,
    error,
    /** True once the login is done; false when it was cancelled or failed (`error`). */
    async login(url: string): Promise<boolean> {
      const mine = ++run.current
      setError(null)
      setWaiting(true)
      try {
        return (await accessLogin.start(url)) && mine === run.current
      } catch (e) {
        if (mine === run.current) setError(e instanceof Error ? e.message : String(e))
        return false
      } finally {
        if (mine === run.current) setWaiting(false)
      }
    },
    cancel: () => {
      run.current++
      void accessLogin.cancel().catch(() => undefined)
      setWaiting(false)
    },
  }
}

/** Shown when the Access login ends while the app is in use: until a new one, nothing loads. */
export function AccessBanner() {
  const queryClient = useQueryClient()
  const ended = accessEnded.use()
  const url = serverUrlStore.use()
  const { waiting, error, login, cancel } = useAccessLogin()
  if (!ended || !url) return null

  async function again(server: string) {
    if (!(await login(server))) return
    accessEnded.set(false)
    void queryClient.invalidateQueries()
  }
  return (
    <div
      role="status"
      className="z-40 flex flex-wrap items-center gap-x-3 gap-y-1 border-b-2 border-outline bg-warning px-4 py-1.5 text-[13px] font-medium text-warning-foreground"
    >
      <KeyRound className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        {waiting
          ? 'Log in on the page that opened in your browser.'
          : (error ?? 'Your Cloudflare Access login has ended. Log in again to reach your library.')}
      </span>
      <Button size="sm" variant="outline" onClick={() => (waiting ? cancel() : void again(url))}>
        {waiting ? 'Cancel' : 'Log in with your browser'}
      </Button>
    </div>
  )
}
