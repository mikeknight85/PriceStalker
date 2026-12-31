/**
 * Lightweight in-memory circuit breaker for scraper proxies.
 *
 * When a configured proxy (such as tinyproxy at MaxClients) stalls or refuses
 * CONNECT tunnels, failing fast during a short cooldown prevents every queued
 * product from burning the full `browser_timeout` (60s+) against the same
 * wedged proxy.
 */

interface CircuitState {
  consecutiveFailures: number;
  openedAt: number | null;
}

const FAILURE_THRESHOLD = 3;
const COOLDOWN_MS = 60_000;

const circuits = new Map<string, CircuitState>();

function normalizeProxyKey(proxyUrl: string): string {
  try {
    const parsed = new URL(proxyUrl.trim());
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return proxyUrl.trim();
  }
}

export function isProxyCircuitOpen(proxyUrl: string | null | undefined, nowMs = Date.now()): boolean {
  if (!proxyUrl || !proxyUrl.trim()) return false;
  const key = normalizeProxyKey(proxyUrl);
  const state = circuits.get(key);
  if (!state || state.openedAt === null) return false;
  if (nowMs - state.openedAt >= COOLDOWN_MS) {
    // Half-open: allow the next probe/request through and reset state.
    circuits.delete(key);
    return false;
  }
  return true;
}

export function getProxyCircuitRemainingMs(proxyUrl: string | null | undefined, nowMs = Date.now()): number {
  if (!proxyUrl || !proxyUrl.trim()) return 0;
  const key = normalizeProxyKey(proxyUrl);
  const state = circuits.get(key);
  if (!state || state.openedAt === null) return 0;
  return Math.max(0, COOLDOWN_MS - (nowMs - state.openedAt));
}

export function recordProxyFailure(proxyUrl: string | null | undefined, nowMs = Date.now()): boolean {
  if (!proxyUrl || !proxyUrl.trim()) return false;
  const key = normalizeProxyKey(proxyUrl);
  const state = circuits.get(key) ?? { consecutiveFailures: 0, openedAt: null };
  state.consecutiveFailures += 1;
  if (state.consecutiveFailures >= FAILURE_THRESHOLD && state.openedAt === null) {
    state.openedAt = nowMs;
  }
  circuits.set(key, state);
  return state.openedAt !== null;
}

export function recordProxySuccess(proxyUrl: string | null | undefined): void {
  if (!proxyUrl || !proxyUrl.trim()) return;
  circuits.delete(normalizeProxyKey(proxyUrl));
}

export function resetProxyCircuits(): void {
  circuits.clear();
}
