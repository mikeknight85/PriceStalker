import axios, { AxiosError } from 'axios';
import { load } from 'cheerio';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { logger } from '../../../utils/system/logger';
import { settingsCache } from '../../../utils/cache';
import {
  getHeaders,
  detectBotChallenge,
  detectSiteMaintenance,
  PageNotAvailableError,
  SiteMaintenanceError
} from '../transport';
import { RetailerConfig } from '../../../models';
import { withRetry } from '../../../utils/system/retry';
import { scrubUrlCredentials } from '../../../utils/system/logging/scrubber';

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
      { maxRetries: 1, logDetails: { retailer_domain: domain, product_url: url, requestId } },
      'Axios',
      'Scraper'
    );
    const latency = Date.now() - start;
    const status = response.status;
    const finalUrl = response.request?.res?.responseUrl || response.request?.url || url;
    logger.debug(`Scraper | Axios | [${requestId || 'N/A'}] | Success | Status: ${status} | Url: ${finalUrl} | Latency: ${latency}ms`, 'Scraper', {
      requestId,
      latency,
      status,
      url,
      finalUrl,
      proxy: currentProxy ? true : false,
      domain
    });
  } catch (err: any) {
    const isProxyErr = currentProxy && (
      err.code === 'ECONNREFUSED' || 
      err.code === 'EHOSTUNREACH' || 
      err.code === 'ENETUNREACH' || 
      err.code === 'ECONNRESET' ||
      err.message?.toLowerCase().includes('proxy') ||
      err.message?.toLowerCase().includes('tunnel')
    );

    if (isProxyErr && !strictProxy) {
      extractionSteps.push(`Request | Proxy Fallback | Proxy failed (${err.code || 'Error'}). Retrying without proxy.`);
      logger.warn(`Scraper | Axios | [${requestId || 'N/A'}] | Proxy connection failed (${err.message}). Retrying without proxy.`, 'Scraper', { requestId, domain, retailer_domain: domain, product_url: url });
      
      const fallbackStart = Date.now();
      try {
        response = await withRetry(
          () => axios.get(url, { headers, timeout, httpsAgent: undefined }),
          { maxRetries: 2, logDetails: { retailer_domain: domain, product_url: url, requestId } },
          'Axios-Fallback',
          'Scraper'
        );
        const latency = Date.now() - fallbackStart;
        const status = response.status;
        const finalUrl = response.request?.res?.responseUrl || response.request?.url || url;
        logger.debug(`Scraper | Axios | [${requestId || 'N/A'}] | Success (Proxy Fallback) | Status: ${status} | Url: ${finalUrl} | Latency: ${latency}ms`, 'Scraper', {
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

  let html = response.data;
  if (typeof html !== 'string') html = JSON.stringify(html);

  const finalUrl = response.request?.res?.responseUrl || response.request?.url;
  if (finalUrl) {
    validateUrl(url, finalUrl, html, extractionSteps, requestId);
  }

  return html;
}

function handleAxiosError(err: any, url: string, extractionSteps: string[], requestId?: string) {
  const status = err.response?.status;
  const errCode = err.code || (status ? `HTTP ${status}` : 'Unknown');
  logger.debug(`Scraper | Axios | [${requestId || 'N/A'}] | Error Code: ${errCode}`, 'Scraper', { requestId });
  
  if (status === 404 || status === 410) {
    // Bot walls (Akamai, Cloudflare, ...) sometimes serve their block page
    // with a 404 status. Inspect the body before declaring the page gone —
    // a blocked scrape must be treated as a challenge, not a deleted product.
    const body = typeof err.response?.data === 'string' ? err.response.data : '';
    if (body) {
      try {
        const $body = load(body);
        const challenge = detectBotChallenge(body, $body);
        if (challenge) {
          extractionSteps.push(`Request | Challenge | ${challenge} served as HTTP ${status}`);
          throw new BotChallengeError(`${challenge} (served as HTTP ${status})`);
        }
        const maintenance = detectSiteMaintenance(body, $body);
        if (maintenance) {
          extractionSteps.push(`Request | Maintenance | ${maintenance} served as HTTP ${status}`);
          throw new SiteMaintenanceError(`${maintenance} (served as HTTP ${status})`);
        }
      } catch (detectErr) {
        if (detectErr instanceof BotChallengeError || detectErr instanceof SiteMaintenanceError) throw detectErr;
        // A body we cannot parse is not evidence the page is gone or blocked;
        // fall through to the plain 404 handling.
      }
    }
    throw new PageNotAvailableError(`Page not found (${status}): ${url}`, status === 410 ? 'http_410' : 'http_404');
  }

  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (typeof status === 'number' && status >= 520 && status <= 526)
  ) {
    const body = typeof err.response?.data === 'string' ? err.response.data : '';
    let maintenance: string | null = null;
    if (body) {
      try {
        const $body = load(body);
        // Cloudflare often serves JS challenges with HTTP 503 — preserve bot
        // challenge precedence so proxy/browser fallback still runs.
        const challenge = detectBotChallenge(body, $body);
        if (challenge) {
          extractionSteps.push(`Request | Challenge | ${challenge} served as HTTP ${status}`);
          throw new BotChallengeError(`${challenge} (served as HTTP ${status})`);
        }
        maintenance = detectSiteMaintenance(body, $body);
      } catch (detectErr) {
        if (detectErr instanceof BotChallengeError) throw detectErr;
      }
    }
    const statusLabels: Record<number, string> = {
      502: 'Bad Gateway',
      503: 'Service Unavailable',
      504: 'Gateway Timeout',
    };
    const statusLabel = statusLabels[status] || 'Origin Server Error';
    const detail = maintenance ? `${maintenance} (HTTP ${status})` : `HTTP ${status} ${statusLabel}`;
    extractionSteps.push(`Request | Maintenance | ${detail}`);
    throw new SiteMaintenanceError(detail);
  }

  if (status === 500) {
    const body = typeof err.response?.data === 'string' ? err.response.data : '';
    if (body) {
      try {
        const maintenance = detectSiteMaintenance(body, load(body));
        if (maintenance) {
          extractionSteps.push(`Request | Maintenance | ${maintenance} (HTTP 500)`);
          throw new SiteMaintenanceError(`${maintenance} (HTTP 500)`);
        }
      } catch (detectErr) {
        if (detectErr instanceof SiteMaintenanceError) throw detectErr;
      }
    }
  }

  if (err instanceof AxiosError && status === 403) {
    throw new BotChallengeError('HTTP 403 Forbidden');
  } else if (err instanceof AxiosError && status === 429) {
    extractionSteps.push('Request | Challenge | HTTP 429 Too Many Requests');
    throw new BotChallengeError('HTTP 429 Too Many Requests');
  } else if (err instanceof AxiosError && status === 406) {
    // Fastly and several other WAFs answer a plain HTTP client with a bare 406
    // and an empty body rather than a challenge page (#394). Nothing in the
    // response identifies it as a block, so without this branch it fell to the
    // generic `throw err` below and surfaced as `unknown_scrape_failure` --
    // which teaches the domain nothing, so every later scrape repeats it.
    //
    // Escalated unconditionally rather than after a body inspection, as with
    // 403: the characteristic response has no body to inspect. A *genuine*
    // content-negotiation 406 is not a response this scraper can provoke --
    // `getHeaders` sends `Accept: text/html,...,*/*;q=0.8`, and a `*/*` term
    // means every representation is acceptable, so a conforming origin has
    // nothing to refuse. A 406 here is therefore always a middlebox, never
    // negotiation.
    extractionSteps.push('Request | Challenge | HTTP 406 Not Acceptable');
    throw new BotChallengeError('HTTP 406 Not Acceptable');
  } else if (err.code === 'ERR_FR_TOO_MANY_REDIRECTS' || err.message?.toLowerCase().includes('maximum number of redirects exceeded')) {
    extractionSteps.push(`Request | Redirect Loop | ${err.message || 'Maximum number of redirects exceeded'}`);
    throw new BotChallengeError('Redirect Loop (Queue-it / Anti-Bot Challenge)');
  } else {
    extractionSteps.push(`Request | Error | ${errCode}: ${err.message}`);
    throw err;
  }
}

function validateUrl(
  originalUrl: string,
  finalUrl: string,
  html: string,
  extractionSteps: string[],
  requestId?: string
) {
  try {
    const finalObj = new URL(finalUrl);
    const originalObj = new URL(originalUrl);
    const finalPath = finalObj.pathname.toLowerCase();
    const maintenancePatterns = [
      '/maintenance',
      '/site-maintenance',
      '/under-maintenance',
      '/downtime',
      '/service-unavailable'
    ];
    if (
      maintenancePatterns.some(
        pattern => finalPath === pattern || finalPath.startsWith(`${pattern}/`) || finalPath.startsWith(`${pattern}.`)
      )
    ) {
      extractionSteps.push(`Request | Maintenance | Redirected to maintenance page: ${finalUrl}`);
      throw new SiteMaintenanceError(`Redirected to maintenance page: ${finalUrl}`);
    }

    const errorPatterns = ['/404', '/not-found', '/error', '/search', '/unsupported'];
    const isErrorPath = errorPatterns.some(pattern => finalPath.startsWith(pattern));
    
    if (isErrorPath || (originalObj.pathname.length > 5 && (finalPath === '/' || finalPath === ''))) {
      if (html) {
        try {
          const maintenance = detectSiteMaintenance(html, load(html));
          if (maintenance) {
            extractionSteps.push(`Request | Maintenance | ${maintenance} (redirected to ${finalUrl})`);
            throw new SiteMaintenanceError(`${maintenance} (redirected to ${finalUrl})`);
          }
        } catch (detectErr) {
          if (detectErr instanceof SiteMaintenanceError) throw detectErr;
        }
      }
      const retailerDomain = originalObj.hostname.replace(/^www\./, '');
      logger.warn(`Scraper | Axios | [${requestId || 'N/A'}] | Soft 404 | Redirected from ${originalUrl} to ${finalUrl}`, 'Scraper', {
        requestId,
        retailer_domain: retailerDomain,
        product_url: originalUrl,
      });
      throw new PageNotAvailableError(`Soft 404: Redirected to error or root page: ${finalUrl}`, 'redirected_to_error_page');
    }
  } catch (urlErr) {
    if (urlErr instanceof PageNotAvailableError || urlErr instanceof SiteMaintenanceError) throw urlErr;
  }
}

export class BotChallengeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BotChallengeError';
  }
}

