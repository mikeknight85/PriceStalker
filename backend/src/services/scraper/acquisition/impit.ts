import { logger } from '../../../utils/system/logger';
import { settingsCache } from '../../../utils/cache';
import {
  fetchImpitHtml,
  ImpitFetchResult,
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
  body: string;
  response: { status: number; headers: Record<string, string> };

  constructor(status: number, body: string, retryAfter?: string | null) {
    super(`Request failed with status code ${status}`);
    this.name = 'ImpitStatusError';
    this.status = status;
    this.body = body;
    this.response = {
      status,
      headers: retryAfter ? { 'retry-after': retryAfter } : {},
    };
  }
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

    // Every non-2xx leaves here as a status error. `withRetry` decides from the
    // status whether to try again, and `handleImpitError` classifies whatever
    // survives, so a retryable status (429, 5xx) cannot skip classification.
    if (fetchResult.status < 200 || fetchResult.status >= 300) {
      throw new ImpitStatusError(fetchResult.status, fetchResult.body, fetchResult.retryAfter);
    }

    return fetchResult;
  };

  let result: ImpitFetchResult | undefined;
  const start = Date.now();
  try {
    result = await withRetry(
      () => executeRequest(currentProxy || undefined),
      { maxRetries: 1, logDetails: { retailer_domain: domain, product_url: url, requestId } },
      'Impit',
      'Scraper'
    );
    const latency = Date.now() - start;
    logger.debug(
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
        { requestId, domain, retailer_domain: domain, product_url: url }
      );

      const fallbackStart = Date.now();
      try {
        result = await withRetry(
          () => executeRequest(undefined),
          { maxRetries: 2, logDetails: { retailer_domain: domain, product_url: url, requestId } },
          'Impit-Fallback',
          'Scraper'
        );
        const latency = Date.now() - fallbackStart;
        logger.debug(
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
        handleImpitError(fallbackErr, url, extractionSteps, requestId);
      }
    } else {
      handleImpitError(err, url, extractionSteps, requestId);
    }
  }

  if (!result) {
    throw new Error('Request failed to yield a response');
  }

  if (result.finalUrl) {
    validateFinalUrl(url, result.finalUrl, result.body, extractionSteps, 'Impit', requestId);
  }

  return result.body;
}

function handleImpitError(err: unknown, url: string, extractionSteps: string[], requestId?: string): never {
  const errCode = errorCodeFor(err);
  logger.debug(`Scraper | Impit | [${requestId || 'N/A'}] | Error Code: ${errCode}`, 'Scraper', { requestId });

  if (err instanceof ImpitStatusError) {
    classifyHttpStatus(err.status, err.body, url, extractionSteps);
  }

  if (isRedirectLoopError(err)) {
    const message = err instanceof Error ? err.message : 'Maximum number of redirects exceeded';
    extractionSteps.push(`Request | Redirect Loop | ${message}`);
    throw new BotChallengeError('Redirect Loop (Queue-it / Anti-Bot Challenge)');
  }

  const message = scrubUrlCredentials(err instanceof Error ? err.message : String(err));
  extractionSteps.push(`Request | Error | ${errCode}: ${message}`);
  throw err;
}
