import fs from 'node:fs'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { configDefaults, defineConfig } from 'vitest/config'

const LICENSE_FILE = /^(licen[cs]e|copying|notice)/i

/** THIRD_PARTY_NOTICES.txt in dist (T13.3): name, version, licence and licence text of every npm
 * package bundled into the app. dist ships in the server image and the Windows and Android apps. */
function thirdPartyNotices(): Plugin {
  return {
    name: 'krill-third-party-notices',
    apply: 'build',
    generateBundle() {
      const dirs = new Set<string>()
      for (const id of this.getModuleIds()) {
        const m = id.replace(/\\/g, '/').match(/^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)
        if (m && !id.startsWith('\0')) dirs.add(m[1])
      }
      const seen = new Map<string, string>()
      for (const dir of dirs) {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
          name: string
          version: string
          license?: string
          homepage?: string
        }
        const texts = fs
          .readdirSync(dir)
          .filter((f) => LICENSE_FILE.test(f))
          .sort()
          .map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim())
        const entry = [`${pkg.name} ${pkg.version}`, `License: ${pkg.license ?? 'see project'}`]
        if (pkg.homepage) entry.push(pkg.homepage)
        seen.set(`${pkg.name}@${pkg.version}`, [...entry, ...texts.map((t) => `\n${t}`)].join('\n'))
      }
      const body = [...seen.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, text]) => `${'='.repeat(78)}\n${text}\n`)
      this.emitFile({
        type: 'asset',
        fileName: 'THIRD_PARTY_NOTICES.txt',
        source: [
          'Third-party software in the Krill web app',
          '',
          'Krill includes the following software, under these licences.',
          '',
          ...body,
        ].join('\n'),
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), thirdPartyNotices()],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  server: {
    port: 5173,
    // Dev: the API runs on 4747 (docker compose dev stack or `uv run uvicorn`).
    proxy: Object.fromEntries(
      ['/api', '/rest', '^/s/' /* album share links */].map((p) => [
        p,
        process.env.KRILL_API ?? 'http://127.0.0.1:4747',
      ]),
    ),
  },
  build: { outDir: 'dist' },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    exclude: [...configDefaults.exclude, 'e2e/**'],
  },
})
