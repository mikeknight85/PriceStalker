import { load } from 'cheerio';
import { logger } from '../../../utils/system/logger';
import {
  detectBotChallenge,
  detectSiteMaintenance,
  PageNotAvailableError,
  SiteMaintenanceError
} from '../transport';

export class BotChallengeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BotChallengeError';
  }
}

const ORIGIN_DOWN_LABELS: Record<number, string> = {
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

function isOriginDownStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 526);
}

/** Runs a detector over an error body. A body we cannot parse is not evidence of anything. */
function inspectBody(body: string, detect: typeof detectBotChallenge): string | null {
  if (!body) return null;
  try {
    return detect(body, load(body));
  } catch {
    return null;
  }
}

/**
 * Classifies a non-2xx HTTP status into BotChallengeError, SiteMaintenanceError
 * or PageNotAvailableError. Shared by the Axios and impit transports so a rule
 * added for one cannot be missing from the other. Returns normally when the
 * status says nothing specific, leaving the caller to rethrow its own error.
 *
 * Call it only once retries are exhausted: 429 and 5xx are worth retrying
 * first, and only one that survives is evidence about the site.
 */
export function classifyHttpStatus(
  status: number,
  body: string,
  url: string,
  extractionSteps: string[]
): void {
  if (status === 404 || status === 410) {
    // Bot walls (Akamai, Cloudflare, ...) sometimes serve their block page
    // with a 404 status. Inspect the body before declaring the page gone —
    // a blocked scrape must be treated as a challenge, not a deleted product.
    const challenge = inspectBody(body, detectBotChallenge);
    if (challenge) {
      extractionSteps.push(`Request | Challenge | ${challenge} served as HTTP ${status}`);
      throw new BotChallengeError(`${challenge} (served as HTTP ${status})`);
    }
    const maintenance = inspectBody(body, detectSiteMaintenance);
    if (maintenance) {
      extractionSteps.push(`Request | Maintenance | ${maintenance} served as HTTP ${status}`);
      throw new SiteMaintenanceError(`${maintenance} (served as HTTP ${status})`);
    }
    throw new PageNotAvailableError(
      `Page not found (${status}): ${url}`,
      status === 410 ? 'http_410' : 'http_404'
    );
  }

  if (isOriginDownStatus(status)) {
    // Cloudflare often serves JS challenges with HTTP 503 — preserve bot
    // challenge precedence so proxy/browser fallback still runs.
    const challenge = inspectBody(body, detectBotChallenge);
    if (challenge) {
      extractionSteps.push(`Request | Challenge | ${challenge} served as HTTP ${status}`);
      throw new BotChallengeError(`${challenge} (served as HTTP ${status})`);
    }
    const maintenance = inspectBody(body, detectSiteMaintenance);
    const statusLabel = ORIGIN_DOWN_LABELS[status] || 'Origin Server Error';
    const detail = maintenance ? `${maintenance} (HTTP ${status})` : `HTTP ${status} ${statusLabel}`;
    extractionSteps.push(`Request | Maintenance | ${detail}`);
    throw new SiteMaintenanceError(detail);
  }

  if (status === 500) {
    const maintenance = inspectBody(body, detectSiteMaintenance);
    if (maintenance) {
      extractionSteps.push(`Request | Maintenance | ${maintenance} (HTTP 500)`);
      throw new SiteMaintenanceError(`${maintenance} (HTTP 500)`);
    }
  }

  if (status === 403) {
    throw new BotChallengeError('HTTP 403 Forbidden');
  }

  if (status === 429) {
    extractionSteps.push('Request | Challenge | HTTP 429 Too Many Requests');
    throw new BotChallengeError('HTTP 429 Too Many Requests');
  }

  if (status === 406) {
    // Fastly and several other WAFs answer a plain HTTP client with a bare 406
    // and an empty body rather than a challenge page (#394). Nothing in the
    // response identifies it as a block, so without this branch it fell to the
    // caller's generic rethrow and surfaced as `unknown_scrape_failure` --
    // which teaches the domain nothing, so every later scrape repeats it.
    //
    // Escalated unconditionally rather than after a body inspection, as with
    // 403: the characteristic response has no body to inspect. A *genuine*
    // content-negotiation 406 is not a response this scraper can provoke --
    // both transports send an `Accept` header ending in a `*/*` term, which
    // means every representation is acceptable, so a conforming origin has
    // nothing to refuse. A 406 here is therefore always a middlebox, never
    // negotiation.
    extractionSteps.push('Request | Challenge | HTTP 406 Not Acceptable');
    throw new BotChallengeError('HTTP 406 Not Acceptable');
  }
}

export function isRedirectLoopError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; name?: unknown; message?: unknown };
  if (record.code === 'ERR_FR_TOO_MANY_REDIRECTS' || record.name === 'TooManyRedirects') {
    return true;
  }
  const msg = typeof record.message === 'string' ? record.message.toLowerCase() : '';
  return (
    msg.includes('maximum number of redirects exceeded') ||
    msg.includes('too many redirects') ||
    msg.includes('maximum redirect limit')
  );
}

const PROXY_ERROR_CODES = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET']);
const IMPIT_PROXY_ERROR_NAMES = new Set(['ProxyError', 'ProxyTunnelError', 'ProxyAuthRequired']);

export function isProxyConnectionError(err: unknown, hasProxy: boolean): boolean {
  if (!hasProxy || !err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; name?: unknown; message?: unknown };
  if (typeof record.code === 'string' && PROXY_ERROR_CODES.has(record.code)) {
    return true;
  }
  if (typeof record.name === 'string' && IMPIT_PROXY_ERROR_NAMES.has(record.name)) {
    return true;
  }
  // impit messages embed the requested URL, and a product slug may itself
  // contain "proxy" or "tunnel". Drop it before matching on words.
  const msg = typeof record.message === 'string'
    ? record.message.replace(/\burl: "[^"]*"/g, '').toLowerCase()
    : '';
  return (
    msg.includes('proxy') ||
    msg.includes('tunnel') ||
    msg.includes('connection refused') ||
    msg.includes('connectionrefused') ||
    msg.includes('connection reset') ||
    msg.includes('connect error')
  );
}

const MAINTENANCE_PATHS = [
  '/maintenance',
  '/site-maintenance',
  '/under-maintenance',
  '/downtime',
  '/service-unavailable'
];

/** Rejects a response whose redirects ended on a maintenance, error or root page. */
export function validateFinalUrl(
  originalUrl: string,
  finalUrl: string,
  html: string,
  extractionSteps: string[],
  transportLabel: string,
  requestId?: string
): void {
  let finalPath: string;
  let originalObj: URL;
  try {
    finalPath = new URL(finalUrl).pathname.toLowerCase();
    originalObj = new URL(originalUrl);
  } catch {
    return;
  }

  if (
    MAINTENANCE_PATHS.some(
      pattern => finalPath === pattern || finalPath.startsWith(`${pattern}/`) || finalPath.startsWith(`${pattern}.`)
    )
  ) {
    extractionSteps.push(`Request | Maintenance | Redirected to maintenance page: ${finalUrl}`);
    throw new SiteMaintenanceError(`Redirected to maintenance page: ${finalUrl}`);
  }

  const errorPatterns = ['/404', '/not-found', '/error', '/search', '/unsupported'];
  const isErrorPath = errorPatterns.some(pattern => finalPath.startsWith(pattern));

  if (isErrorPath || (originalObj.pathname.length > 5 && (finalPath === '/' || finalPath === ''))) {
    const maintenance = inspectBody(html, detectSiteMaintenance);
    if (maintenance) {
      extractionSteps.push(`Request | Maintenance | ${maintenance} (redirected to ${finalUrl})`);
      throw new SiteMaintenanceError(`${maintenance} (redirected to ${finalUrl})`);
    }
    logger.warn(
      `Scraper | ${transportLabel} | [${requestId || 'N/A'}] | Soft 404 | Redirected from ${originalUrl} to ${finalUrl}`,
      'Scraper',
      {
        requestId,
        retailer_domain: originalObj.hostname.replace(/^www\./, ''),
        product_url: originalUrl,
      }
    );
    throw new PageNotAvailableError(
      `Soft 404: Redirected to error or root page: ${finalUrl}`,
      'redirected_to_error_page'
    );
  }
}
