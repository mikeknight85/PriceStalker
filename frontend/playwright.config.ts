import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  // `click()` waits for animation frames, and every extra worker is another
  // Chromium rendering in software on the same cores. One worker roughly halves
  // click latency on a busy machine and costs a few seconds (issue #402).
  // `fullyParallel` stays on so `--workers=N` still works where there are cores
  // to spare.
  workers: 1,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    // No screenshots in the trace. They are a continuous screencast, recorded
    // for every test and discarded when it passes, and they took about two
    // thirds of the compositor's CPU time. Clicks wait on that same compositor:
    // when it is starved they hang on "waiting for element to be visible,
    // enabled and stable" until the test times out, while everything else on
    // the page still responds (issue #402). A failed test keeps its trace, with
    // DOM snapshots, network and console, plus a screenshot of the final state.
    trace: { mode: 'retain-on-failure', screenshots: false, snapshots: true, sources: true },
    screenshot: 'only-on-failure',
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
