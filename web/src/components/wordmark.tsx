import { cn } from '@/lib/utils'

/** The krill wordmark, always lower case (docs/brand/krill-wordmark.svg): the k is a cable whose plug
 * takes the user's accent, the rest the text colour. The font size sets its size, and its
 * baseline sits where text of that size has it. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <svg
      role="img"
      aria-label="krill"
      viewBox="15 5 380 135"
      fill="none"
      stroke="currentColor"
      className={cn('h-[1.25em] w-auto shrink-0 text-lg', className)}
    >
      <path
        d="M24 14V106M68 44L42 66C36 72 40 78 48 74C70 62 66 106 92 106H104"
        strokeWidth="12"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <g transform="translate(68 44) rotate(-40)">
        <path d="M20 0H42" strokeWidth="10" />
        <path d="M45 0H50" strokeWidth="7" strokeLinecap="round" />
        <rect x="-4" y="-13" width="28" height="26" rx="4" fill="var(--krill-accent)" stroke="none" />
      </g>
      <path
        transform="translate(16.73 15.68) scale(.86)"
        strokeWidth="9.3"
        d="M130 38.6V112M130 74C130 52 143 41.15 159.75 41.15C166.5 41.15 172.5 42.6 178 45.4M200 43.25H231.2V107.35M199.1 107.35H263.7M231.2 8.4V24M286.8 13.05H318V107.35M285.9 107.35H350.5M373.6 13.05H404.8V107.35M372.7 107.35H437.3"
      />
    </svg>
  )
}
