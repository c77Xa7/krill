import { useQuery } from '@tanstack/react-query'

import { Button } from '@/components/ui/button'
import { Section } from '@/features/settings/section'
import { isNative, KrillPlayer } from '@/lib/platform'

/** Settings, Android Auto: Krill does not stream mixes, so one picked in the car opens in its own
 * app, which Android allows an app off screen only with this permission (decision 208). */
export function CarSection() {
  const mixes = useQuery({
    queryKey: ['car-mixes'],
    queryFn: () => KrillPlayer.carMixes(),
    enabled: isNative(),
    refetchOnWindowFocus: 'always', // back from Android's page
  })
  if (!isNative()) return null
  return (
    <Section
      title="Android Auto"
      description="A mix you pick in the car plays in the app it is from: SoundCloud, Mixcloud, or YouTube Music for YouTube, which needs a paid plan in the car. Mixes from other sites can’t play there."
    >
      {mixes.data?.allowed ? (
        <p className="text-sm font-medium">Krill may open mixes from the car.</p>
      ) : (
        <>
          <p className="max-w-[65ch] text-sm">
            Android asks for “Display over other apps” before Krill may open another app from the car. Krill
            uses it for nothing else.
          </p>
          <div>
            <Button variant="outline" onClick={() => void KrillPlayer.allowCarMixes()}>
              Allow opening mixes
            </Button>
          </div>
        </>
      )}
    </Section>
  )
}
