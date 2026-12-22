import axios, { AxiosError } from 'axios';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { logger } from '../../../utils/system/logger';
import { settingsCache } from '../../../utils/cache';
import { getHeaders } from '../transport';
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

export { BotChallengeError };

export interface StandardAcquisitionOptions {
  url: string;
  domain: string;
  domainConfig?: RetailerConfig;
  extractionSteps: string[];
  requestId?: string;
  /** When true, proxy connection failures throw immediately rather than falling back to unproxied request */
  strictProxy?: boolean;
}

export async function acquireStandardHtml(options: StandardAcquisitionOptions): Promise<string> {
  const { url, domain, domainConfig, extractionSteps, requestId, strictProxy } = options;
  const httpProxyAll = await settingsCache.getHttpProxyAll();
  const useProxy = domainConfig?.use_proxy_http !== undefined && domainConfig?.use_proxy_http !== null
    ? domainConfig.use_proxy_http
    : (domainConfig?.use_proxy ? true : httpProxyAll);

  const timeoutSetting = await settingsCache.get('scraper_timeout');
  const timeout = timeoutSetting ? parseInt(timeoutSetting, 10) : 30000;
  const headers = await getHeaders(domainConfig?.user_agent || undefined);

  const currentProxy = useProxy ? await settingsCache.getScraperProxy() : undefined;
  const httpsAgent = currentProxy ? new HttpsProxyAgent(currentProxy) : undefined;
  
  if (currentProxy) {
    // Scrubbed at the source, not left to the logger (issue #165).
    //
    // The logger does scrub `details`, so the console and system_logs were
    // safe. extractionSteps is not only logged: it is attached to the scrape
    // result and returned as `trace` in the admin retailer-test response
    // (routes/admin/retailers.ts), which never passes through the logger at
    // all. A proxy configured as http://user:pass@host therefore left its
    // password in an HTTP response body.
    //
    // Fixing it here rather than at each consumer means every present and
    // future path is covered by construction: the secret never enters the
    // array. CLAUDE.md's rule is not to write credentials in the first place,
    // and the scrubber is a backstop rather than a licence.
    const proxySource = domainConfig?.use_proxy_http
      ? 'Retailer HTTP'
      : (httpProxyAll ? 'Global System' : 'Legacy Retailer');
    extractionSteps.push(`Request | Proxy | Using: ${scrubUrlCredentials(currentProxy)} (${proxySource})`);
  }
  extractionSteps.push(`Request | HTTP | UA: ${headers['User-Agent'] ? 'Yes' : 'No'} | Proxy: ${currentProxy ? 'Yes' : 'No'}`);

  let response;
  const start = Date.now();
  try {
    response = await withRetry(
      () => axios.get(url, { headers, timeout, httpsAgent }),
      { maxRetries: 1 },
      'Axios',
      'Scraper'
    );
    const latency = Date.now() - start;
    const status = response.status;
    const finalUrl = response.request?.res?.responseUrl || response.request?.url || url;
    logger.info(`Scraper | Axios | [${requestId || 'N/A'}] | Success | Status: ${status} | Url: ${finalUrl} | Latency: ${latency}ms`, 'Scraper', {
      requestId,
      latency,
      status,
      url,
      finalUrl,
      proxy: currentProxy ? true : false,
      domain
    });
  } catch (err: any) {
    if (isProxyConnectionError(err, Boolean(currentProxy)) && !strictProxy) {
      extractionSteps.push(`Request | Proxy Fallback | Proxy failed (${err.code || 'Error'}). Retrying without proxy.`);
      logger.warn(`Scraper | Axios | [${requestId || 'N/A'}] | Proxy connection failed (${err.message}). Retrying without proxy.`, 'Scraper', { requestId, domain });
      
      const fallbackStart = Date.now();
      try {
        response = await withRetry(
          () => axios.get(url, { headers, timeout, httpsAgent: undefined }),
          { maxRetries: 2 },
          'Axios-Fallback',
          'Scraper'
        );
        const latency = Date.now() - fallbackStart;
        const status = response.status;
        const finalUrl = response.request?.res?.responseUrl || response.request?.url || url;
        logger.info(`Scraper | Axios | [${requestId || 'N/A'}] | Success (Proxy Fallback) | Status: ${status} | Url: ${finalUrl} | Latency: ${latency}ms`, 'Scraper', {
          requestId,
          latency,
          status,
          url,
          finalUrl,
          proxy: false,
          domain
        });
      } catch (fallbackErr: any) {
        handleAxiosError(fallbackErr, url, extractionSteps, requestId);
      }
    } else {
      handleAxiosError(err, url, extractionSteps, requestId);
    }
  }

  if (!response) {
    throw new Error('Request failed to yield a response');
  }

  const finalUrl = response.request?.res?.responseUrl || response.request?.url;
  if (finalUrl) {
    validateFinalUrl(url, finalUrl, 'Axios', requestId);
  }

  let html = response.data;
  if (typeof html !== 'string') html = JSON.stringify(html);
  return html;
}

function handleAxiosError(err: any, url: string, extractionSteps: string[], requestId?: string) {
  const status = err.response?.status;
  const errCode = err.code || (status ? `HTTP ${status}` : 'Unknown');
  logger.debug(`Scraper | Axios | [${requestId || 'N/A'}] | Error Code: ${errCode}`, 'Scraper', { requestId });

  if (typeof status === 'number') {
    const body = typeof err.response?.data === 'string' ? err.response.data : '';
    if (status === 404 || status === 410 || (err instanceof AxiosError && (status === 403 || status === 406))) {
      classifyHttpStatus(status, body, url, extractionSteps);
    }
  }

  // #357's escalation, kept, with the redirect check moved onto this branch's
  // shared `isRedirectLoopError` helper rather than its inlined predecessor.
  if (err instanceof AxiosError && status === 403) {
    throw new BotChallengeError('HTTP 403 Forbidden');
  } else if (err instanceof AxiosError && status === 429) {
    extractionSteps.push('Request | Challenge | HTTP 429 Too Many Requests');
    throw new BotChallengeError('HTTP 429 Too Many Requests');
  } else if (isRedirectLoopError(err)) {
    extractionSteps.push(`Request | Redirect Loop | ${err.message || 'Maximum number of redirects exceeded'}`);
    throw new BotChallengeError('Redirect Loop (Queue-it / Anti-Bot Challenge)');
  }

  extractionSteps.push(`Request | Error | ${errCode}: ${err.message}`);
  throw err;
}
