import { useQuery } from '@tanstack/react-query'
import { ListChecks } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { plural } from '@/features/library/format'
import { listPlans } from '@/features/plans/api'
import { planDialog } from '@/features/plans/store'

const STATUS: Record<string, string> = {
  draft: 'To review',
  partial: 'Partly applied',
  failed: 'Failed',
}

/** Change plans that need the user: proposals waiting for review (AI, MusicBrainz, imports…)
 * and plans that failed or were only partly applied, each opening the review dialog. Shown at
 * the top of History; nothing when there are none. */
export function PlansToReview() {
  const plans = useQuery({
    queryKey: ['plans'],
    queryFn: async () => (await Promise.all(Object.keys(STATUS).map((s) => listPlans(s)))).flat(),
  })
  if (plans.isError) return <p className="mb-4 text-destructive">{plans.error.message}</p>
  if (!plans.data?.length) return null
  return (
    <section aria-labelledby="plans-to-review" className="mb-6 flex flex-col gap-2">
      <h2 id="plans-to-review" className="text-lg font-bold">
        Waiting for Review and Failed
      </h2>
      <ul className="flex flex-col gap-2">
        {plans.data.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => planDialog.open({ kind: 'review', planId: p.id })}
              className="flex w-full items-center gap-3 rounded-lg border-2 border-outline bg-surface-raised px-4 py-3 text-left hover:bg-accent"
            >
              <ListChecks className="size-5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{p.title}</span>
                <span className="block text-[13px] text-muted-foreground">
                  {plural(p.counts.total as number, 'change')} · {new Date(p.created_at).toLocaleString()}
                </span>
              </span>
              <Badge variant={p.status === 'draft' ? 'default' : 'outline'}>
                {STATUS[p.status] ?? p.status}
              </Badge>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
