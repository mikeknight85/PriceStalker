import type { Impit, ImpitOptions } from 'impit';
import { logger } from '../../../utils/system/logger';
import { scrubUrlCredentials } from '../../../utils/system/logging/scrubber';
import { parseUserAgent } from './user-agent';

export type ImpitBrowserProfile = 'chrome' | 'firefox';

export interface ImpitFetchOptions {
  url: string;
  browser?: ImpitBrowserProfile;
  proxyUrl?: string;
  timeoutMs?: number;
  referrer?: string;
  acceptLanguage?: string;
}

export interface ImpitFetchResult {
  status: number;
  body: string;
  finalUrl: string;
  browser: ImpitBrowserProfile;
  retryAfter?: string | null;
}

type ImpitModule = typeof import('impit');

const MAX_CACHED_CLIENTS = 8;
const clientCache = new Map<string, Impit>();

let impitModulePromise: Promise<ImpitModule | null> | null = null;
let loadFailureLogged = false;

async function loadImpitModule(): Promise<ImpitModule | null> {
  if (!impitModulePromise) {
    impitModulePromise = import('impit').catch((err: unknown) => {
      if (!loadFailureLogged) {
        loadFailureLogged = true;
        const msg = err instanceof Error ? err.message : String(err);
        logger.warn(`Scraper | Impit | Native module unavailable (${msg}). Falling back to standard HTTP.`, 'Scraper');
      }
      return null;
    });
  }
  return impitModulePromise;
}

export async function isImpitAvailable(): Promise<boolean> {
  const mod = await loadImpitModule();
  return Boolean(mod?.Impit);
}

/**
 * Maps a resolved User-Agent string to an impit browser profile.
 *
 * impit owns the TLS/HTTP2 fingerprint and matching User-Agent/Client-Hint
 * headers for each profile, so we only select the browser family rather than
 * overriding impit's internal headers with Axios headers.
 */
export function resolveImpitBrowser(userAgent?: string | null): ImpitBrowserProfile {
  if (!userAgent) return 'chrome';
  const identity = parseUserAgent(userAgent);
  return identity.family === 'firefox' ? 'firefox' : 'chrome';
}

function getOrCreateClient(
  ImpitClass: ImpitModule['Impit'],
  browser: ImpitBrowserProfile,
  proxyUrl?: string
): Impit {
  const cacheKey = `${browser}|${proxyUrl || ''}|follow`;
  const existing = clientCache.get(cacheKey);
  if (existing) {
    return existing;
  }

  if (clientCache.size >= MAX_CACHED_CLIENTS) {
    const oldestKey = clientCache.keys().next().value;
    if (oldestKey !== undefined) {
      clientCache.delete(oldestKey);
    }
  }

  const clientOptions: ImpitOptions = {
    browser,
    followRedirects: true,
    ...(proxyUrl ? { proxyUrl } : {}),
  };

  const client = new ImpitClass(clientOptions);
  clientCache.set(cacheKey, client);
  return client;
}

export function clearImpitClientCache(): void {
  clientCache.clear();
}

/**
 * The Node error code Axios would have reported for an impit failure.
 *
 * impit's errors carry a class name and a dump of the Rust error, never a
 * `code`. Retry, proxy fallback and transport-failure classification all key on
 * the code, so without one they behave differently on this transport.
 */
function nodeErrorCodeFor(err: Error): string | undefined {
  if (err.name.includes('Timeout') || err.message.includes('source: TimedOut')) return 'ECONNABORTED';
  // The peer accepted the connection and closed it without answering. A dying
  // proxy does either this or a TCP reset, depending on a race over when the
  // close lands. Axios reports both as ECONNRESET ("socket hang up").
  if (err.name === 'RemoteProtocolError') return 'ECONNRESET';
  if (err.message.includes('kind: ConnectionReset')) return 'ECONNRESET';
  if (err.message.includes('kind: ConnectionRefused')) return 'ECONNREFUSED';
  if (err.message.includes('"dns error"')) return 'ENOTFOUND';
  return undefined;
}

/** Adds the matching Node error code, and removes proxy credentials from the message. */
function normalizeImpitError(err: unknown, timedOut: boolean): unknown {
  if (!(err instanceof Error)) return err;
  const code = timedOut ? 'ECONNABORTED' : nodeErrorCodeFor(err);
  const normalized = new Error(scrubUrlCredentials(err.message));
  normalized.name = err.name;
  return code ? Object.assign(normalized, { code }) : normalized;
}

/**
 * Fetches a URL using impit's browser-impersonating TLS/HTTP2 transport.
 */
export async function fetchImpitHtml(options: ImpitFetchOptions): Promise<ImpitFetchResult> {
  const mod = await loadImpitModule();
  if (!mod?.Impit) {
    throw new Error('Impit native transport is not available');
  }

  const browser = options.browser || 'chrome';
  const rawTimeout = options.timeoutMs;
  const timeoutMs = typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0
    ? rawTimeout
    : 30000;
  // Only pass non-fingerprint headers so impit's TLS/HTTP2 profile, User-Agent,
  // Client Hints, and header order stay internally consistent.
  const headers: Record<string, string> = {
    'Accept-Language': options.acceptLanguage || 'en-US,en;q=0.9',
  };
  if (options.referrer) {
    headers['Referer'] = options.referrer;
  }

  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const client = getOrCreateClient(mod.Impit, browser, options.proxyUrl);
    const response = await client.fetch(options.url, {
      method: 'GET',
      headers,
      // `timeout` restarts on every redirect hop, so a slow chain could hold a
      // scrape for twenty times the setting. The signal bounds all of it.
      timeout: timeoutMs,
      signal,
      redirect: 'follow',
    });

    const body = await response.text();
    return {
      status: response.status,
      body,
      finalUrl: response.url || options.url,
      browser,
      retryAfter: response.headers.get('retry-after'),
    };
  } catch (err: unknown) {
    // Whichever of the two limits fires first words its error differently.
    throw normalizeImpitError(err, signal.aborted);
  }
}
