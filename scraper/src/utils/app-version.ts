import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

function readPackageVersion(): string {
  let dir = path.dirname(new URL(import.meta.url).pathname);
  for (let depth = 0; depth < 6; depth++) {
    try {
      const candidate = path.join(dir, 'package.json');
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        if (typeof parsed.version === 'string' && parsed.version) return parsed.version;
      }
    } catch {
      // Ignore malformed package.json
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return 'unknown';
}

let cachedChromiumVersion: string | null | undefined;

/**
 * Lazily queries and caches the installed Chromium version so container
 * startup is not blocked by spawning a subprocess.
 */
export function getChromiumVersion(): string | null {
  if (cachedChromiumVersion !== undefined) return cachedChromiumVersion;
  const executable = process.env.PUPPETEER_EXECUTABLE_PATH?.trim();
  if (!executable) {
    cachedChromiumVersion = null;
    return null;
  }
  try {
    cachedChromiumVersion = execFileSync(executable, ['--version'], { timeout: 2000, encoding: 'utf8' }).trim() || null;
  } catch {
    cachedChromiumVersion = null;
  }
  return cachedChromiumVersion;
}

export const SCRAPER_VERSION = process.env.APP_VERSION?.trim() || readPackageVersion();
export const SCRAPER_CHANNEL = process.env.APP_CHANNEL?.trim() || (SCRAPER_VERSION.includes('-beta') ? 'beta' : 'stable');
export const SCRAPER_GIT_SHA = process.env.GIT_SHA?.trim() || null;
export const SCRAPER_BUILD_DATE = process.env.BUILD_DATE?.trim() || null;
