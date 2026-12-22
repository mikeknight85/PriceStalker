/**
 * In-memory cookie jar for Cloudflare `cf_clearance` tokens.
 *
 * Persisting full Chromium `userDataDir` profiles across session retirements
 * causes disk bloat inside the 1 GB `/tmp` tmpfs, `SingletonLock` races when
 * `MAX_BROWSERS > 1`, and carryover of poisoned anti-bot state. Caching only
 * `cf_clearance` keyed by `(origin, proxyUrl, userAgent)` keeps sessions
 * disposable while avoiding cold Turnstile challenges after idle retirements.
 */

export interface ClearanceCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

const DEFAULT_MAX_ENTRIES = 200;

export class CfClearanceJar {
  private readonly store = new Map<string, ClearanceCookie>();
  private readonly maxEntries: number;

  constructor(maxEntries = DEFAULT_MAX_ENTRIES) {
    this.maxEntries = maxEntries;
  }

  private key(origin: string, proxyUrl: string | null | undefined, userAgent: string | null | undefined): string {
    return `${origin}|${proxyUrl ?? ''}|${userAgent ?? ''}`;
  }

  get(
    origin: string,
    proxyUrl: string | null | undefined,
    userAgent: string | null | undefined,
    nowMs = Date.now()
  ): ClearanceCookie | undefined {
    const k = this.key(origin, proxyUrl, userAgent);
    const cookie = this.store.get(k);
    if (!cookie) return undefined;
    if (cookie.expires > 0 && cookie.expires * 1000 <= nowMs) {
      this.store.delete(k);
      return undefined;
    }
    return cookie;
  }

  set(
    origin: string,
    proxyUrl: string | null | undefined,
    userAgent: string | null | undefined,
    cookie: ClearanceCookie,
    nowMs = Date.now()
  ): void {
    if (cookie.expires > 0 && cookie.expires * 1000 <= nowMs) return;
    const k = this.key(origin, proxyUrl, userAgent);
    if (this.store.has(k)) {
      this.store.delete(k);
    } else if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(k, cookie);
  }

  delete(origin: string, proxyUrl: string | null | undefined, userAgent: string | null | undefined): void {
    this.store.delete(this.key(origin, proxyUrl, userAgent));
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

export const cfClearanceJar = new CfClearanceJar();

/**
 * Normalizes an `Accept-Language` string for CDP `Network.setUserAgentOverride`.
 *
 * Chromium's CDP implementation expects plain comma-separated language tags
 * without `;q=` weights and synthesizes quality weights itself; passing
 * `'en-US,en;q=0.9'` results in `'en-US,en;q=0.9;q=0.9'`.
 */
export function normalizeAcceptLanguage(raw?: string): string {
  const trimmed = raw?.trim();
  if (!trimmed) return 'en-US,en';
  const normalized = trimmed
    .split(',')
    .map(part => part.split(';')[0].trim())
    .filter(Boolean)
    .join(',');
  return normalized || 'en-US,en';
}
