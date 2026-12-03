import { defineConfig, devices } from '@playwright/test';

// Chromium lives inside node_modules so the project stays self-contained:
//   PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium
process.env.PLAYWRIGHT_BROWSERS_PATH = '0';

const PORT = 4173;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
      },
    },
  ],
  // Specs that target an already running server (hosted build, dev server + backend) skip this.
  webServer: process.env.HOSTED_URL || process.env.PIPELINE_E2E ? undefined : {
    // Test build: exposes window.__ghostband and has no backend configured.
    command: 'npx vite build --mode test && npx vite preview --port 4173 --strictPort',
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
