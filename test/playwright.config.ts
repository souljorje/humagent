import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { defineConfig } from '@playwright/test';

// Concurrent runs must not clean up each other's traces. Workers inherit the run ID.
const run = (process.env.HUMAGENT_PLAYWRIGHT_RUN ??= randomUUID());

export default defineConfig({
  testDir: fileURLToPath(new URL('./browser/', import.meta.url)),
  testMatch: '**/*.playwright.ts',
  fullyParallel: true,
  workers: 2,
  forbidOnly: !!process.env.CI,
  maxFailures: process.env.CI ? 1 : 0,
  timeout: 30000,
  expect: { timeout: 10000 },
  outputDir: fileURLToPath(
    new URL(`../.local/playwright-results/${run}/`, import.meta.url),
  ),
  reporter: 'list',
  use: {
    viewport: { width: 1440, height: 1000 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
