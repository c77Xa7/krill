import { parseChangelog } from './changelog'

const TEXT = `# Changelog

About it, with a [link](x.md).

## [Unreleased]

## [0.2.0] - 2027-01-05

### Added
- One thing
  over two lines. See [the guide](docs/guide.md).
- Another

### Fixed

- A bug

### Before this changelog
Only words.

## [0.1.0] - 2026-12-30
### Added
- The start
`

it('reads versions, dates and joined lines, and leaves out what is empty', () => {
  expect(parseChangelog(TEXT)).toEqual([
    {
      version: '0.2.0',
      date: '2027-01-05',
      groups: [
        { title: 'Added', items: ['One thing over two lines. See the guide.', 'Another'] },
        { title: 'Fixed', items: ['A bug'] },
      ],
    },
    { version: '0.1.0', date: '2026-12-30', groups: [{ title: 'Added', items: ['The start'] }] },
  ])
})

it('reads the real one', async () => {
  const { default: text } = await import('../../../../CHANGELOG.md?raw')
  const versions = parseChangelog(text)
  expect(versions.at(-1)?.groups.map((g) => g.title)).toContain('Added')
  expect(JSON.stringify(versions)).not.toContain('](')
})
