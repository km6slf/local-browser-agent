import { defineConfig } from 'vitest/config';

// End-to-end tests with a real browser and the forked nanobrowser: NANOBROWSER_DIST=<fork>/dist npm run test:e2e
export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.e2e.ts'],
    testTimeout: 30000,
    hookTimeout: 90000,
    fileParallelism: false,
  },
});
