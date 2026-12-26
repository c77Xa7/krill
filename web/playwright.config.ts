import { defineConfig, devices } from '@playwright/test'

// End-to-end suite (T3.10). Starts its own API on a throwaway database with the generated
// test library (scripts/e2e_server.py) and a Vite dev server that proxies to it.
const API = 4749
const WEB = 5175
const DB = process.env.E2E_DATABASE_URL ? ` --database-url ${process.env.E2E_DATABASE_URL}` : ''

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 30_000,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${WEB}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: [
    {
      command: `uv run --project ../server python ../scripts/e2e_server.py --port ${API}${DB}`,
      url: `http://127.0.0.1:${API}/api/health`,
      timeout: 180_000,
      reuseExistingServer: false,
    },
    {
      command: `pnpm exec vite --port ${WEB} --strictPort --host 127.0.0.1 --bypass-lock`,
      url: `http://127.0.0.1:${WEB}`,
      env: { KRILL_API: `http://127.0.0.1:${API}` },
      timeout: 60_000,
      reuseExistingServer: false,
    },
  ],
})
