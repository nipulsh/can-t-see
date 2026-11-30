import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  // The packaged-app smoke test needs a fresh `npm run dist`; run it with `npm run test:packaged`.
  testIgnore: process.env.CHEEEETING_TEST_PACKAGED ? [] : ['**/packaged.spec.ts'],
  timeout: 60_000,
  workers: 1,
  reporter: [['list']],
});
