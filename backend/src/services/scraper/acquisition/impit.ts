import { logger } from '../../../utils/system/logger';
import { settingsCache } from '../../../utils/cache';
import {
  fetchImpitHtml,
  ImpitFetchResult,
  PageNotAvailableError,
  resolveImpitBrowser,
  resolveUserAgent
} from '../transport';
import { RetailerConfig } from '../../../models';
import { withRetry } from '../../../utils/system/retry';
import { scrubUrlCredentials } from '../../../utils/system/logging/scrubber';
import {
  BotChallengeError,
  classifyHttpStatus,
  isProxyConnectionError,
  isRedirectLoopError,
  validateFinalUrl
} from './http-response';

export interface ImpitAcquisitionOptions {
  url: string;
  domain: string;
  domainConfig?: RetailerConfig;
  extractionSteps: string[];
  requestId?: string;
  /** When true, proxy connection failures throw immediately rather than falling back to unproxied request */
  strictProxy?: boolean;
}

class ImpitStatusError extends Error {
  status: number;
  response: { status: number; headers: Record<string, string> };

  constructor(status: number, message: string, retryAfter?: string | null) {
    super(message);
    this.name = 'ImpitStatusError';
    this.status = status;
    this.response = {
      status,
      headers: retryAfter ? { 'retry-after': retryAfter } : {},
    };
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function errorCodeFor(err: unknown): string {
  if (!err || typeof err !== 'object') return 'Unknown';
  const record = err as { code?: unknown; status?: unknown; name?: unknown };
  if (typeof record.code === 'string' && record.code) return record.code;
  if (typeof record.status === 'number') return `HTTP ${record.status}`;
  if (typeof record.name === 'string' && record.name !== 'Error') return record.name;
  return 'Unknown';
}

export async function acquireImpitHtml(options: ImpitAcquisitionOptions): Promise<string> {
  const { url, domain, domainConfig, extractionSteps, requestId, strictProxy } = options;
  const httpProxyAll = await settingsCache.getHttpProxyAll();
  const useProxy = domainConfig?.use_proxy_http !== undefined && domainConfig?.use_proxy_http !== null
    ? domainConfig.use_proxy_http
    : (domainConfig?.use_proxy ? true : httpProxyAll);

  const timeoutSetting = await settingsCache.get('scraper_timeout');
  const parsedTimeout = timeoutSetting ? parseInt(timeoutSetting, 10) : NaN;
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 30000;
  const resolvedUa = await resolveUserAgent(domainConfig?.user_agent || undefined);
  const browser = resolveImpitBrowser(resolvedUa);
  const referrer = domainConfig?.referrer || (await settingsCache.getDefaultReferrer()) || undefined;
  const currentProxy = useProxy ? await settingsCache.getScraperProxy() : undefined;

  if (currentProxy) {
    const proxySource = domainConfig?.use_proxy_http
      ? 'Retailer HTTP'
      : (httpProxyAll ? 'Global System' : 'Legacy Retailer');
    extractionSteps.push(`Request | Proxy | Using: ${scrubUrlCredentials(currentProxy)} (${proxySource})`);
  }
  extractionSteps.push(`Request | Impit | Profile: ${browser} | Proxy: ${currentProxy ? 'Yes' : 'No'}`);

  const executeRequest = async (proxyUrl?: string): Promise<ImpitFetchResult> => {
    let fetchResult: ImpitFetchResult;
    try {
      fetchResult = await fetchImpitHtml({
        url,
        browser,
        proxyUrl,
        timeoutMs,
        referrer,
      });
    } catch (err: unknown) {
      // Normalize impit timeout error names so withRetry's timeout condition catches them.
      if (err && typeof err === 'object') {
        const record = err as { name?: unknown; code?: unknown };
        if (typeof record.name === 'string' && record.name.includes('Timeout') && !record.code) {
          record.code = 'ECONNABORTED';
        }
      }
      throw err;
    }

    if (isRetryableStatus(fetchResult.status)) {
      throw new ImpitStatusError(
        fetchResult.status,
        `Request failed with status code ${fetchResult.status}`,
        fetchResult.retryAfter
      );
    }

    if (fetchResult.status < 200 || fetchResult.status >= 300) {
      classifyHttpStatus(fetchResult.status, fetchResult.body, url, extractionSteps);
      throw new ImpitStatusError(
        fetchResult.status,
        `Request failed with status code ${fetchResult.status}`
      );
    }

    return fetchResult;
  };

  let result: ImpitFetchResult | undefined;
  const start = Date.now();
  try {
    result = await withRetry(
      () => executeRequest(currentProxy || undefined),
      { maxRetries: 1 },
      'Impit',
      'Scraper'
    );
    const latency = Date.now() - start;
    logger.info(
      `Scraper | Impit | [${requestId || 'N/A'}] | Success | Status: ${result.status} | Url: ${result.finalUrl} | Latency: ${latency}ms`,
      'Scraper',
      {
        requestId,
        latency,
        status: result.status,
        url,
        finalUrl: result.finalUrl,
        proxy: Boolean(currentProxy),
        browser,
        domain
      }
    );
  } catch (err: unknown) {
    if (isProxyConnectionError(err, Boolean(currentProxy)) && !strictProxy) {
      const errCode = errorCodeFor(err);
      const errMessage = scrubUrlCredentials(err instanceof Error ? err.message : String(err));
      extractionSteps.push(`Request | Proxy Fallback | Proxy failed (${errCode}). Retrying without proxy.`);
      logger.warn(
        `Scraper | Impit | [${requestId || 'N/A'}] | Proxy connection failed (${errMessage}). Retrying without proxy.`,
        'Scraper',
        { requestId, domain }
      );

      const fallbackStart = Date.now();
      try {
        result = await withRetry(
          () => executeRequest(undefined),
          { maxRetries: 2 },
          'Impit-Fallback',
          'Scraper'
        );
        const latency = Date.now() - fallbackStart;
        logger.info(
          `Scraper | Impit | [${requestId || 'N/A'}] | Success (Proxy Fallback) | Status: ${result.status} | Url: ${result.finalUrl} | Latency: ${latency}ms`,
          'Scraper',
          {
            requestId,
            latency,
            status: result.status,
            url,
            finalUrl: result.finalUrl,
            proxy: false,
            browser,
            domain
          }
        );
      } catch (fallbackErr: unknown) {
        handleImpitError(fallbackErr, extractionSteps, requestId);
      }
    } else {
      handleImpitError(err, extractionSteps, requestId);
    }
  }

  if (!result) {
    throw new Error('Request failed to yield a response');
  }

  if (result.finalUrl) {
    validateFinalUrl(url, result.finalUrl, 'Impit', requestId);
  }

  return result.body;
}

function handleImpitError(err: unknown, extractionSteps: string[], requestId?: string): never {
  const errCode = errorCodeFor(err);
  logger.debug(`Scraper | Impit | [${requestId || 'N/A'}] | Error Code: ${errCode}`, 'Scraper', { requestId });

  if (err instanceof PageNotAvailableError || err instanceof BotChallengeError) {
    throw err;
  }

  if (isRedirectLoopError(err)) {
    const message = err instanceof Error ? err.message : 'Maximum number of redirects exceeded';
    extractionSteps.push(`Request | Redirect Loop | ${message}`);
    throw new BotChallengeError('Redirect Loop (Queue-it / Anti-Bot Challenge)');
  }

  // 429 has to escalate here as well as on the Axios path (#357), and it has
  // to be done in this handler rather than beside the status check above.
  //
  // `isRetryableStatus` catches 429 *before* `classifyHttpStatus` is reached,
  // so a rate-limited response leaves `withRetry` as a bare `ImpitStatusError`
  // -- which `acquireHtml` does not recognise, so neither the HTTP-proxy retry
  // nor the browser fallback runs and the scrape just fails. #357 added exactly
  // that escalation for Axios, and without this the impersonated transport
  // silently undoes it on the domains it is turned on for: a bot-walled
  // retailer is the one most likely to answer 429.
  //
  // Placed after `withRetry` has given up on purpose. A 429 is worth retrying
  // with backoff first, and only a 429 that survives the retries is evidence
  // the transport itself is being refused.
  if (err instanceof ImpitStatusError && err.status === 429) {
    extractionSteps.push('Request | Challenge | HTTP 429 Too Many Requests');
    throw new BotChallengeError('HTTP 429 Too Many Requests');
  }

  const message = scrubUrlCredentials(err instanceof Error ? err.message : String(err));
  extractionSteps.push(`Request | Error | ${errCode}: ${message}`);
  throw err;
}
