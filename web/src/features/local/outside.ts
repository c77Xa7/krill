import { CapacitorHttp } from '@capacitor/core'
import { invoke } from '@tauri-apps/api/core'

import { isDesktop, isNative } from '@/lib/platform'

import { version } from '../../../package.json'

const HEADERS = { 'User-Agent': `Krill/${version} ( https://krillfm.cc )` }

/** Another site's answer. The app shells ask from outside the web view: Mixcloud does not let a page
 * read its answer, and MusicBrainz wants to know which app is asking. `url` is where it led. */
export async function outside(url: string): Promise<{ url: string; text: string }> {
  if (isNative()) {
    const r = await CapacitorHttp.get({ url, headers: HEADERS, responseType: 'text' })
    if (r.status >= 400) throw new Error(String(r.status))
    return { url: r.url || url, text: typeof r.data === 'string' ? r.data : JSON.stringify(r.data) }
  }
  if (isDesktop()) return invoke('fetch_outside', { url })
  const r = await fetch(url)
  if (!r.ok) throw new Error(String(r.status))
  return { url: r.url, text: await r.text() }
}
