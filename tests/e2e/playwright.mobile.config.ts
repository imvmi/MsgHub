import { defineConfig } from '@playwright/test';

// All API responses in mobile.spec.ts are fixtures; no Worker or database needed.
export default defineConfig({
  testDir: '.',
  testMatch: 'mobile.spec.ts',
  workers: 1,
  timeout: 60000,
  use: {
    baseURL: 'http://localhost:4173',
    screenshot: 'only-on-failure',
    trace: 'off',
    launchOptions:
      process.platform === 'darwin'
        ? { executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }
        : {},
  },
  webServer: {
    command: 'npm run dev:web -- --host localhost --port 4173 --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
  },
});
