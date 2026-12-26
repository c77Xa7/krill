import type { ReactNode } from 'react'

import { Wordmark } from '@/components/wordmark'
import { cn } from '@/lib/utils'

const STEPS = ['Server', 'Account', 'Library'] as const

interface AuthScreenProps {
  /** Bold first word of the heading. */
  strong: string
  /** Light remainder of the heading. */
  light: string
  intro: ReactNode
  /** Index into STEPS for first-run screens; omit on the sign-in screen. */
  step?: number
  aside?: ReactNode
  children: ReactNode
}

export function AuthScreen({ strong, light, intro, step, aside, children }: AuthScreenProps) {
  return (
    <main className="flex min-h-0 flex-1 flex-col px-4 py-6 sm:px-8 sm:py-8">
      <header data-on-accent="" className="flex items-center justify-between">
        <Wordmark className="text-[30px]" />
        {step !== undefined && (
          <ol className="flex items-center gap-1 text-[13px]" aria-label="Setup progress">
            {STEPS.map((label, i) => (
              <li key={label} className="flex items-center gap-1">
                {i > 0 && <span className="h-0.5 w-3 bg-outline sm:w-5" aria-hidden="true" />}
                <span
                  aria-current={i === step ? 'step' : undefined}
                  className={cn(
                    'rounded-full border-2 px-2.5 py-0.5',
                    i === step
                      ? 'border-outline bg-surface-raised font-semibold text-foreground'
                      : 'border-transparent text-muted-foreground',
                  )}
                >
                  <span className="font-mono text-[11px]">{i + 1}</span> {label}
                </span>
              </li>
            ))}
          </ol>
        )}
      </header>

      <div className="flex flex-1 items-center py-10 sm:justify-center sm:py-16">
        <section className="panel w-full max-w-[440px] p-6 shadow-hard-lg sm:p-8">
          <h1 className="text-[30px] leading-[1.1] sm:text-[34px]">
            <span className="font-bold">{strong}</span> <span className="font-light">{light}</span>
          </h1>
          <p className="mt-3 text-muted-foreground">{intro}</p>
          {aside && <div className="mt-5">{aside}</div>}
          <div className="mt-7">{children}</div>
        </section>
      </div>
    </main>
  )
}
