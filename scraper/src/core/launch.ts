/**
 * Chromium launch configuration for the stealth scraper (issue #313).
 *
 * Separated from `SessionManager` so `BROWSER_HEADLESS` parsing and
 * Chromium launch argument construction can be unit-tested without
 * launching a browser process.
 */

export interface HeadlessConfig {
  headless: boolean;
  warning?: string;
}

/**
 * Parses `BROWSER_HEADLESS` from the environment, defaulting to `true`.
 *
 * Only an explicit `'false'` (case-insensitive, trimmed) switches the
 * scraper to headful mode; invalid values fall back to `true` with a
 * warning so a typo never silently fails without an X server.
 */
export function parseBrowserHeadless(raw: string | undefined): HeadlessConfig {
  if (raw === undefined) return { headless: true };
  const normalized = raw.trim().toLowerCase();
  if (normalized === '' || normalized === 'true') return { headless: true };
  if (normalized === 'false') return { headless: false };
  return {
    headless: true,
    warning: `Ignoring BROWSER_HEADLESS="${raw}": expected "true" or "false", using true`,
  };
}

export interface BuildLaunchOptionsInput {
  executablePath?: string;
  headless: boolean;
  userDataDir: string;
  proxyUrl: string | null;
  userAgent: string;
}

export interface BrowserLaunchOptions extends Record<string, unknown> {
  executablePath: string;
  headless: boolean;
  userDataDir: string;
  args: string[];
}

/**
 * Builds the `puppeteer.launch()` options for a pooled browser session.
 */
export function buildLaunchOptions(input: BuildLaunchOptionsInput): BrowserLaunchOptions {
  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1920,1080',
  ];

  if (!input.headless) {
    args.push('--start-maximized');
  }

  if (input.proxyUrl) {
    args.push(`--proxy-server=${input.proxyUrl}`);
  }

  args.push(`--user-agent=${input.userAgent}`);

  return {
    executablePath: input.executablePath || '/usr/bin/chromium',
    headless: input.headless,
    userDataDir: input.userDataDir,
    args,
  };
}
