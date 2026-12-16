import type { Impit, ImpitOptions } from 'impit';
import { logger } from '../../../utils/system/logger';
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
  const client = getOrCreateClient(mod.Impit, browser, options.proxyUrl);

  // Only pass non-fingerprint headers so impit's TLS/HTTP2 profile, User-Agent,
  // Client Hints, and header order stay internally consistent.
  const headers: Record<string, string> = {
    'Accept-Language': options.acceptLanguage || 'en-US,en;q=0.9',
  };
  if (options.referrer) {
    headers['Referer'] = options.referrer;
  }

  const response = await client.fetch(options.url, {
    method: 'GET',
    headers,
    timeout: timeoutMs,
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
}
