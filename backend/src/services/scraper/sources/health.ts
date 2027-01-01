/**
 * What the last call to each price source ended with (issue #352).
 *
 * A key that was revoked or a quota that is used up fails the same way on every
 * check, so those answers pause the source instead of being repeated for every
 * product. The last error is also what Admin shows next to the key.
 *
 * Kept in memory: a restart clears it, and the next call finds out again.
 */
export interface PriceSourceError {
  message: string;
  at: string;
  /** Set while calls are paused because of this error. */
  paused_until: string | null;
}

const DEFAULT_PAUSE_MS = 60 * 60 * 1000;
/** A `Retry-After` beyond this is not believed. */
const MAX_PAUSE_MS = 24 * 60 * 60 * 1000;
/** Bad key, used-up quota or credits, refused key, rate limit. */
const PAUSING_STATUSES: ReadonlySet<number> = new Set([401, 402, 403, 429]);

const lastErrors = new Map<string, PriceSourceError>();

interface HttpErrorResponse {
  status?: number;
  data?: unknown;
  headers?: Record<string, unknown>;
}

function responseOf(error: unknown): HttpErrorResponse | undefined {
  return error && typeof error === 'object' ? (error as { response?: HttpErrorResponse }).response : undefined;
}

/** One line for the trace and for Admin. Never contains the key. */
export function describePriceSourceError(error: unknown): string {
  const response = responseOf(error);
  if (response?.status) {
    // Errors are answered as { error: { code, message } }. Only a plain code is
    // repeated: the rest is text from a third party.
    const code = (response.data as { error?: { code?: unknown } } | undefined)?.error?.code;
    return `HTTP ${response.status}${typeof code === 'string' && /^[a-z0-9_]{1,40}$/i.test(code) ? ` ${code}` : ''}`;
  }
  if ((error as { code?: unknown } | null)?.code === 'ERR_CANCELED') return 'No complete answer in time';
  return error instanceof Error ? error.message : String(error);
}

function pauseFor(error: unknown, now: number): number | null {
  const response = responseOf(error);
  if (!response?.status || !PAUSING_STATUSES.has(response.status)) return null;

  const header = response.headers?.['retry-after'];
  if (typeof header !== 'string' && typeof header !== 'number') return DEFAULT_PAUSE_MS;
  const value = String(header).trim();
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(delay) && delay > 0 ? Math.min(delay, MAX_PAUSE_MS) : DEFAULT_PAUSE_MS;
}

export function recordPriceSourceError(id: string, error: unknown, now: number = Date.now()): PriceSourceError {
  const pause = pauseFor(error, now);
  const entry: PriceSourceError = {
    message: describePriceSourceError(error),
    at: new Date(now).toISOString(),
    paused_until: pause === null ? null : new Date(now + pause).toISOString(),
  };
  lastErrors.set(id, entry);
  return entry;
}

/** After an answer, or when the key changes. */
export function clearPriceSourceError(id: string): void {
  lastErrors.delete(id);
}

export function getPriceSourceError(id: string): PriceSourceError | null {
  return lastErrors.get(id) ?? null;
}

export function isPriceSourcePaused(id: string, now: number = Date.now()): boolean {
  const until = lastErrors.get(id)?.paused_until;
  return !!until && Date.parse(until) > now;
}
