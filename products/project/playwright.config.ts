import { defineConfig, devices } from '@playwright/test';
import { baseURLFor } from '../../shared/env';

/**
 * Per-product Playwright project overrides.
 *
 * Root `playwright.config.ts` already declares a project named "project" with the
 * right testDir and baseURL when you use `--project=project`. Use this
 * standalone config with `--config=products/project/playwright.config.ts`
 * to run Project without the root config's cross-product setup.
 */
const HEADED = process.env.PWHEADLESS === '0';

export default defineConfig({
  testDir: './tests',
  testMatch: /.*\.spec\.ts$/,
  outputDir: 'results/project',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.PWWORKERS ? Number(process.env.PWWORKERS) : undefined,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: baseURLFor('project'),
    headless: !HEADED,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'off',
    actionTimeout: 10_000,
    navigationTimeout: 20000,
  },
  metadata: { product: 'project' },
});
