/** CHANGELOG.md (Keep a Changelog) as Settings shows it. */
export interface Version {
  /** Null: newer than the last numbered version. */
  version: string | null
  date: string | null
  groups: { title: string; items: string[] }[]
}

/** A link's text; the files it leads to are in the repository, not in the app. */
const plain = (s: string) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim()

export function parseChangelog(text: string): Version[] {
  const versions: Version[] = []
  let items: string[] | undefined
  for (const line of text.split(/\r?\n/)) {
    const version = /^## \[([^\]]+)\](?: - (\S+))?/.exec(line)
    const group = /^### (.+)/.exec(line)
    if (version) {
      versions.push({
        version: version[1] === 'Unreleased' ? null : version[1],
        date: version[2] ?? null,
        groups: [],
      })
      items = undefined
    } else if (group && versions.length) {
      items = []
      versions[versions.length - 1].groups.push({ title: group[1].trim(), items })
    } else if (!items || !line.trim()) continue
    else if (line.startsWith('- ')) items.push(line.slice(2))
    else if (items.length) items[items.length - 1] += ` ${line.trim()}`
  }
  return versions
    .map((v) => ({
      ...v,
      groups: v.groups.map((g) => ({ ...g, items: g.items.map(plain) })).filter((g) => g.items.length),
    }))
    .filter((v) => v.groups.length)
}
