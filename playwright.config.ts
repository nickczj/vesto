import { defineConfig, devices } from '@playwright/test'
import {
  APP_SECRET,
  AUTH_PASSWORD,
  AUTH_USER,
  BASE_URL,
  OWNER_STORAGE_STATE,
  PORT,
} from './tests/e2e/support/auth'

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  webServer: {
    // The built server, not `nuxt preview`: preview changes the working
    // directory, and the startup migrator resolves `server/database/migrations`
    // from the cwd. The Docker image runs the entry directly for the same
    // reason, so this is also the shape that deploys.
    //
    // Production, not dev: the dev server does not hydrate cleanly against an
    // empty sheet, so the Add menu never opens.
    command: 'node .output/server/index.mjs',
    url: `http://127.0.0.1:${PORT}/api/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      NODE_ENV: 'production',
      NITRO_HOST: '127.0.0.1',
      NITRO_PORT: String(PORT),
      // The suite never reads the real database. A fresh file is created and
      // migrated on startup because the assertions are structural.
      NUXT_DATABASE_PATH: process.env.NUXT_DATABASE_PATH ?? './data/e2e.db',
      // A production server fails closed without both secrets, so the suite
      // runs against throwaway ones.
      NUXT_AUTH_USER: AUTH_USER,
      NUXT_AUTH_PASSWORD: AUTH_PASSWORD,
      NUXT_APP_SECRET: APP_SECRET,
    },
  },
  projects: [
    {
      // Signs in once through the password form; the specs reuse the cookie.
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], storageState: OWNER_STORAGE_STATE },
      dependencies: ['setup'],
    },
  ],
})
