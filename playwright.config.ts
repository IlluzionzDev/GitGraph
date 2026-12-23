import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  expect: { timeout: 5000 },
  // Every test has its own app, profile and repository, so they can run side by side.
  fullyParallel: true,
  // On Windows and Linux, build machines show the window. Two of those would share one mouse.
  workers: process.env.CI ? (process.platform === 'darwin' ? 2 : 1) : 4,
  reporter: 'list'
})
