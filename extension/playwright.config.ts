import { defineConfig } from '@playwright/test';

// T004: e2e loads the built extension (.output/chrome-mv3) into Chromium-based browsers.
// Extensions need a persistent context; see tests/e2e/fixtures.ts.
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  timeout: 30_000,
  workers: 1,
  projects: [
    { name: 'chromium', use: { channel: 'chromium' } },
    { name: 'msedge', use: { channel: 'msedge' } },
  ],
});
