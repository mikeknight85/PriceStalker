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
 * Parses `BROWSER_HEADLESS` from the environment, defaulting to `false` (Xvfb).
 *
 * Headful Chromium over Xvfb passes modern anti-bot checks (Kasada, Akamai,
 * Cloudflare) that flag headless mode. Only an explicit `'true'`
 * (case-insensitive, trimmed) switches the scraper to headless mode; invalid
 * values fall back to `false` with a warning.
 */
export function parseBrowserHeadless(raw: string | undefined): HeadlessConfig {
  if (raw === undefined) return { headless: false };
  const normalized = raw.trim().toLowerCase();
  if (normalized === '' || normalized === 'false') return { headless: false };
  if (normalized === 'true') return { headless: true };
  return {
    headless: false,
    warning: `Ignoring BROWSER_HEADLESS="${raw}": expected "true" or "false", using false`,
  };
}

export interface BuildLaunchOptionsInput {
  executablePath?: string;
  headless: boolean;
  userDataDir: string;
  proxyUrl: string | null;
  userAgent?: string;
}

export interface BrowserLaunchOptions {
  executablePath: string;
  headless: boolean;
  viewport: { width: number; height: number };
  userAgent?: string;
  proxy?: { server: string; username?: string; password?: string };
  args: string[];
}

function parseProxyOption(proxyUrl: string | null): BrowserLaunchOptions['proxy'] | undefined {
  if (!proxyUrl) return undefined;
  try {
    const parsed = new URL(proxyUrl);
    const server = `${parsed.protocol}//${parsed.host}`;
    const proxy: NonNullable<BrowserLaunchOptions['proxy']> = { server };
    if (parsed.username) proxy.username = decodeURIComponent(parsed.username);
    if (parsed.password) proxy.password = decodeURIComponent(parsed.password);
    return proxy;
  } catch {
    return { server: proxyUrl };
  }
}

/**
 * Builds the `chromium.launchPersistentContext()` options for a pooled browser session.
 */
export function buildLaunchOptions(input: BuildLaunchOptionsInput): BrowserLaunchOptions {
  const args = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1920,1080',
  ];

  if (input.headless) {
    args.push('--disable-gpu');
  } else {
    args.push('--start-maximized');
  }

  return {
    executablePath: input.executablePath || '/usr/bin/chromium',
    headless: input.headless,
    viewport: { width: 1920, height: 1080 },
    userAgent: input.userAgent,
    proxy: parseProxyOption(input.proxyUrl),
    args,
  };
}
