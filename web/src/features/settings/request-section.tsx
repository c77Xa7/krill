import { useMutation } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Section } from '@/features/settings/section'
import { desktopSystem, isDesktop, isNative } from '@/lib/platform'
import { toast } from '@/lib/toast'

import { version } from '../../../package.json'

/** Krill's website keeps the request and emails it on (website/functions/api/request.js). */
const ADDRESS = 'https://krillfm.cc/api/request'
const MIN = 10
const MAX = 2000

async function send(text: string) {
  const app = isNative() ? 'Android' : isDesktop() ? desktopSystem() : 'Browser'
  const failed = 'Couldn’t send your request. Check that you are online, or try again later.'
  let res: Response
  try {
    res = await fetch(ADDRESS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, app: `Krill ${version} (${app})` }),
      signal: AbortSignal.timeout(20_000),
      referrerPolicy: 'no-referrer', // this server's own address is nobody else's business
    })
  } catch {
    throw new Error(failed)
  }
  if (res.ok) return
  const said = (await res.json().catch(() => null)) as { error?: string } | null
  throw new Error(said?.error ?? failed)
}

/** Settings, Feature Requests. */
export function RequestSection() {
  const [text, setText] = useState('')
  const request = useMutation({
    mutationFn: () => send(text.trim()),
    onSuccess: () => {
      setText('')
      toast.success('Sent. Thank you!')
    },
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    request.mutate()
  }
  return (
    <Section
      title="Suggest a Feature"
      description="What would make Krill better for you? Every request is read, but this isn’t a promise that it will be made."
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-[13px] font-medium">
          Your request
          <textarea
            rows={6}
            required
            minLength={MIN}
            maxLength={MAX}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-describedby="request-privacy"
            className="rounded-md border-2 border-outline bg-surface-raised px-3 py-2 text-[14px] font-normal"
          />
        </label>
        <p id="request-privacy" className="max-w-[65ch] text-[13px] text-muted-foreground">
          Sent encrypted to the maker of Krill: what you write, Krill’s version and the kind of app. Your
          name, server and music are not sent, so you won’t get an answer. To stop spam, krillfm.cc keeps a
          scrambled form of your network address.
        </p>
        {request.isError && (
          <p role="alert" className="text-sm font-medium text-destructive">
            {request.error.message}
          </p>
        )}
        <div>
          <Button type="submit" disabled={request.isPending || text.trim().length < MIN}>
            {request.isPending ? 'Sending…' : 'Send request'}
          </Button>
        </div>
      </form>
    </Section>
  )
}
