import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    contextOptions: {
      reducedMotion: 'reduce',
    },
  },
  webServer: {
    // `pnpm exec`, not `pnpm --filter pricestalker-frontend exec`. This config
    // already lives in frontend/, so Playwright spawns the command with that as
    // its cwd and the filter is redundant -- but nesting a filtered pnpm
    // invocation inside the filtered `pnpm --filter ... run test:routes` that
    // started Playwright hangs before vite is reached on some setups, with the
    // run sitting on `HTTP GET http://127.0.0.1:4173/` until it times out
    // (issue #338).
    command: 'pnpm exec vite preview --host 127.0.0.1 --port 4173',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    // Surface the server's own output. The default is 'ignore', which is what
    // made #338 present as a silent stall rather than something diagnosable:
    // vite's startup line (or its failure) never reached the terminal.
    stdout: 'pipe',
    stderr: 'pipe',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
