import { getTrack } from '@/features/library/api'
import { playable, player } from '@/features/player'
import type { DjFrom } from '@/features/player/player'
import { toast } from '@/lib/toast'

/** Auto-DJ from a menu (decision 234). A single track plays first. */
export function playSimilar(from: DjFrom) {
  const one = from.track_ids?.length === 1 ? from.track_ids[0] : null
  void (one ? getTrack(one).then(playable) : Promise.resolve(undefined))
    .then((first) => player.playSimilar(from, first))
    .catch((e: Error) => toast.error(e.message))
}
