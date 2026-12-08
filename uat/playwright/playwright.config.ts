import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 30000,
  retries: 0,
  use: {
    baseURL: process.env.UAT_FRONTEND_URL || 'http://localhost:3000',
    screenshot: 'on',
    trace: 'retain-on-failure',
  },
  reporter: [['list'], ['json', { outputFile: 'results/playwright-results.json' }]],
  outputDir: 'screenshots',
});
