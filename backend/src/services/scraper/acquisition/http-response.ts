import { load } from 'cheerio';
import { logger } from '../../../utils/system/logger';
import { detectBotChallenge, PageNotAvailableError } from '../transport';

export class BotChallengeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BotChallengeError';
  }
}

/**
 * Classifies non-2xx HTTP status codes into BotChallengeError or PageNotAvailableError.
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
    if (body) {
      try {
        const challenge = detectBotChallenge(body, load(body));
        if (challenge) {
          extractionSteps.push(`Request | Challenge | ${challenge} served as HTTP ${status}`);
          throw new BotChallengeError(`${challenge} (served as HTTP ${status})`);
        }
      } catch (detectErr) {
        if (detectErr instanceof BotChallengeError) throw detectErr;
        // A body we cannot parse is not evidence the page is gone or blocked;
        // fall through to the plain 404 handling.
      }
    }
    throw new PageNotAvailableError(
      `Page not found (${status}): ${url}`,
      status === 410 ? 'http_410' : 'http_404'
    );
  }

  if (status === 403) {
    throw new BotChallengeError('HTTP 403 Forbidden');
  }

  if (status === 406) {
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
  const msg = typeof record.message === 'string' ? record.message.toLowerCase() : '';
  return (
    msg.includes('proxy') ||
    msg.includes('tunnel') ||
    msg.includes('connection refused') ||
    msg.includes('connectionrefused') ||
    msg.includes('connection reset') ||
    msg.includes('connect error')
  );
}

export function validateFinalUrl(
  originalUrl: string,
  finalUrl: string,
  transportLabel: string,
  requestId?: string
): void {
  try {
    const finalObj = new URL(finalUrl);
    const originalObj = new URL(originalUrl);
    const finalPath = finalObj.pathname.toLowerCase();
    const errorPatterns = ['/404', '/not-found', '/error', '/search', '/unsupported'];
    const isErrorPath = errorPatterns.some(pattern => finalPath.startsWith(pattern));

    if (isErrorPath || (originalObj.pathname.length > 5 && (finalPath === '/' || finalPath === ''))) {
      logger.warn(
        `Scraper | ${transportLabel} | [${requestId || 'N/A'}] | Soft 404 | Redirected from ${originalUrl} to ${finalUrl}`,
        'Scraper',
        { requestId }
      );
      throw new PageNotAvailableError(
        `Soft 404: Redirected to error or root page: ${finalUrl}`,
        'redirected_to_error_page'
      );
    }
  } catch (urlErr) {
    if (urlErr instanceof PageNotAvailableError) throw urlErr;
  }
}
