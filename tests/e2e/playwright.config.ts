import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  workers: 1,
  fullyParallel: false,
  timeout: 60000,
  use: {
    baseURL: 'http://localhost:8787',
    viewport: { width: 1440, height: 1000 },
    screenshot: 'only-on-failure',
    trace: 'off',
    launchOptions:
      process.platform === 'darwin'
        ? { executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }
        : {},
  },
  webServer: {
    command: 'npm run setup:local && npm run dev -- --port 8787',
    url: 'http://localhost:8787/api/status',
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
});
