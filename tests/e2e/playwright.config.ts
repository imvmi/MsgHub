import { defineConfig } from '@playwright/test';

// One local Worker serves both projects. The console project drives the real API and database;
// the mobile project replaces every API response with fixtures, so it never changes data.
export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 60000,
  use: {
    baseURL: 'http://localhost:8787',
    screenshot: 'only-on-failure',
    trace: 'off',
    launchOptions:
      process.platform === 'darwin'
        ? { executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }
        : {},
  },
  projects: [
    {
      name: 'console',
      testMatch: 'console.spec.ts',
      use: { viewport: { width: 1440, height: 1000 } },
    },
    { name: 'mobile', testMatch: 'mobile.spec.ts' },
  ],
  webServer: {
    command: 'npm run setup:local && npm run dev -- --port 8787',
    url: 'http://localhost:8787/api/status',
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
});
