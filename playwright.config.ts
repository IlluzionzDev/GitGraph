import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  expect: { timeout: 5000 },
  // Every test has its own app, profile and repository, so they can run side by side.
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  reporter: 'list'
})
