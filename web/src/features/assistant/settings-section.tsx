import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  deleteKey,
  getAssistantSettings,
  patchAssistantSettings,
  setKey,
  testKey,
  type AssistantSettings,
} from '@/features/assistant/api'
import { ModelPicker } from '@/features/assistant/model-picker'
import { Section } from '@/features/settings/section'

/** T7.1: OpenRouter key (write-only), model picker, privacy notice and permissions. */
export function AssistantSection() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['assistant-settings'], queryFn: getAssistantSettings })
  const configured = !!settings.data?.configured
  const [key, setKeyText] = useState('')
  const saved = (s: AssistantSettings) => qc.setQueryData(['assistant-settings'], s)
  const onError = (e: Error) => toast.error(e.message)

  const save = useMutation({
    mutationFn: () => setKey(key.trim()),
    onSuccess: (s) => {
      saved(s)
      setKeyText('')
      toast.success('Key saved')
      void qc.invalidateQueries({ queryKey: ['assistant-models'] })
    },
    onError,
  })
  const test = useMutation({
    mutationFn: testKey,
    onSuccess: (r) =>
      toast.success(
        `OpenRouter accepted the key${r.limit != null ? `: $${(r.usage ?? 0).toFixed(2)} of $${r.limit} used` : ''}`,
      ),
    onError,
  })
  const remove = useMutation({ mutationFn: deleteKey, onSuccess: saved, onError })
  const patch = useMutation({ mutationFn: patchAssistantSettings, onSuccess: saved, onError })

  function onSave(e: FormEvent) {
    e.preventDefault()
    if (key.trim()) save.mutate()
  }

  const s = settings.data
  return (
    <div id="assistant">
      <Section
        title="Assistant"
        description="An optional AI assistant that helps you find music and plan tidy-ups, through your own OpenRouter account. It can propose changes but never makes them: you review and approve every change."
      >
        <div
          role="note"
          className="max-w-[65ch] rounded-lg border-2 border-outline bg-surface-raised p-3 text-[13px]"
        >
          <p className="font-medium">Privacy</p>
          <p className="text-muted-foreground">
            When you use the assistant, the parts of your library it looks up (titles, artists, albums, tags
            and, if you allow it below, file paths) are sent to OpenRouter and the model’s provider. Check
            OpenRouter’s privacy settings, such as provider data logging, in your OpenRouter account. Set
            spending limits on your key there too.
          </p>
        </div>

        {s && (
          <>
            {configured ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>
                  Key saved, ending in <span className="font-mono">{s.key_last4}</span>.
                </span>
                <Button size="sm" variant="outline" onClick={() => test.mutate()} disabled={test.isPending}>
                  Test
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => remove.mutate()}
                  disabled={remove.isPending}
                >
                  Delete key
                </Button>
              </div>
            ) : null}
            <form onSubmit={onSave} className="flex max-w-md flex-col gap-1.5">
              <Label htmlFor="openrouter-key">
                {configured ? 'Replace the API key' : 'OpenRouter API key'}
              </Label>
              <div className="flex gap-2">
                <Input
                  id="openrouter-key"
                  type="password"
                  autoComplete="off"
                  value={key}
                  onChange={(e) => setKeyText(e.target.value)}
                />
                <Button type="submit" disabled={!key.trim() || save.isPending}>
                  {save.isPending ? 'Checking…' : 'Save'}
                </Button>
              </div>
              <p className="text-[12px] text-muted-foreground">
                Krill checks the key with OpenRouter, then stores it encrypted on the server. It is never
                shown again.
              </p>
            </form>

            {configured && (
              <div className="flex max-w-xl flex-col gap-1.5">
                <Label>Model</Label>
                <div>
                  <ModelPicker id="assistant-model" />
                </div>
              </div>
            )}

            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={s.include_paths}
                onChange={(e) => patch.mutate({ include_paths: e.target.checked })}
                className="mt-0.5 size-4 accent-[var(--krill-accent)]"
              />
              <span>
                <span className="font-medium">Include file paths</span>
                <span className="block text-muted-foreground">
                  Off by default. Paths can reveal folder names.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={s.allow_app_changes}
                onChange={(e) => patch.mutate({ allow_app_changes: e.target.checked })}
                className="mt-0.5 size-4 accent-[var(--krill-accent)]"
              />
              <span>
                <span className="font-medium">
                  Let the assistant change playlists and saved filters without asking
                </span>
                <span className="block text-muted-foreground">
                  Off by default. File changes always need your approval, whatever this is set to.
                </span>
              </span>
            </label>
          </>
        )}
      </Section>
    </div>
  )
}
