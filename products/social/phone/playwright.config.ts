import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '../tests',
  testMatch: '**/passport-qr.spec.ts',
  outputDir: '../../../results/social-passport',
  workers: 1,
  retries: 0,
  reporter: 'line',
  use: { channel: 'msedge', headless: true },
});
