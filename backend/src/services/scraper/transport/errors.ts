import type { UnavailableReason } from '../../../types/availability';

/**
 * Error thrown when a page is explicitly not available (404, 410, or root redirect).
 *
 * The reason is carried structurally as well as in the message. The message is
 * for a human reading a log; the reason is what gets persisted on the product
 * and rendered back to a user, and parsing it out of prose later was how the
 * notification history ended up saying "404/410" no matter what happened.
 */
export class PageNotAvailableError extends Error {
  readonly reason: UnavailableReason;

  constructor(message: string, reason: UnavailableReason = 'unknown_scrape_failure') {
    super(message);
    this.name = 'PageNotAvailableError';
    this.reason = reason;
  }
}

/**
 * Error thrown when a retailer's site is temporarily down or under maintenance
 * (e.g. HTTP 502/503/504, 520-526, or redirect to a maintenance page).
 *
 * Always treated as transient so monitoring is never paused.
 */
export class SiteMaintenanceError extends Error {
  readonly reason: UnavailableReason = 'site_maintenance';

  constructor(message: string) {
    super(message);
    this.name = 'SiteMaintenanceError';
  }
}

/**
 * Error thrown when the configured scraper proxy fails TCP/CONNECT handshake
 * or is temporarily short-circuited by the proxy circuit breaker.
 */
export class ProxyError extends Error {
  readonly reason: UnavailableReason = 'proxy_failure';
  readonly code: string;

  constructor(message: string, code = 'PROXY_TIMEOUT') {
    super(message);
    this.name = 'ProxyError';
    this.code = code;
  }
}
