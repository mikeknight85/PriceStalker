import { load, type CheerioAPI } from 'cheerio';
import { logger } from '../../../utils/system/logger';
import { settingsCache } from '../../../utils/cache';
import { detectBotChallenge, detectSiteMaintenance, PageNotAvailableError, SiteMaintenanceError } from '../transport';
import { RetailerConfig } from '../../../models';

import { acquireRemoteHtml } from './remote';
import { acquireStandardHtml, BotChallengeError } from './standard';
import { handleAcquisitionFallback } from './fallback';
import { isJsonLdScript } from '../extractors/jsonld-utils';

export interface AcquisitionOptions {
  url: string;
  domain: string;
  domainConfig?: RetailerConfig;
  productId?: number;
  extractionSteps: string[];
  requestId?: string;
}

export interface AcquisitionResult {
  html: string;
  $: CheerioAPI;
  challengeReason: string | null;
  maintenanceReason?: string | null;
  usedRemoteFallback: boolean;
  learnedFlags: any;
}

export async function acquireHtml(options: AcquisitionOptions): Promise<AcquisitionResult> {
  const { url, domain, domainConfig, productId, extractionSteps, requestId } = options;
  let html = '';
  let learnedFlags: any = {};
  let challengeReason: string | null = null;
  let maintenanceReason: string | null = null;
  let usedRemoteFallback = false;

  const useBrowserScraper = domainConfig?.use_browser_scraper || false;

  // Set when the retailer asks for the browser scraper but this install has no
  // `remote_scraper_url`. The remote scraper is optional, so that is a
  // configuration gap rather than a scrape failure: HTTP is still tried, which
  // is what stops a once-flagged domain from being pinned to a path that
  // cannot run. See `acquireRemoteHtml`.
  let remoteScraperUnavailable = false;

  // --- Attempt 1: Remote/Browser (if configured) ---
  if (useBrowserScraper) {
    usedRemoteFallback = true;
    learnedFlags = { use_browser_scraper: true };
    const remoteHtml = await acquireRemoteHtml(options);
    if (remoteHtml === null) {
      remoteScraperUnavailable = true;
      usedRemoteFallback = false;
    } else if (remoteHtml) {
      html = remoteHtml;
    }
  }

  // --- Attempt 2: Standard HTTP (if not configured for the browser, or the
  // browser scraper this install was told to use does not exist) ---
  if (!html && (!useBrowserScraper || remoteScraperUnavailable)) {
    try {
      html = await acquireStandardHtml({
        url,
        domain,
        domainConfig,
        extractionSteps,
        requestId
      });
    } catch (e) {
      if (e instanceof BotChallengeError) {
        challengeReason = e.message;
      } else {
        throw e;
      }
    }
  }

  let $ = load(html || '');
  
  if (html) {
     const htmlChallenge = detectBotChallenge(html, $);
     if (htmlChallenge) {
       challengeReason = htmlChallenge;
     } else {
       const htmlMaintenance = detectSiteMaintenance(html, $);
       if (htmlMaintenance) {
         maintenanceReason = htmlMaintenance;
         extractionSteps.push(`Request | Maintenance | ${htmlMaintenance}`);
       } else {
         checkSoft404($, html, extractionSteps);
       }
     }
  }

  // --- Attempt 2b: Standard HTTP via Proxy (if direct HTTP was blocked, proxy is configured, and direct didn't use a proxy) ---
  const standardHttpRan = !useBrowserScraper || remoteScraperUnavailable;
  const httpProxyAll = await settingsCache.getHttpProxyAll();
  const alreadyUsedHttpProxy = domainConfig?.use_proxy_http !== undefined && domainConfig?.use_proxy_http !== null
    ? domainConfig.use_proxy_http
    : (domainConfig?.use_proxy ? true : httpProxyAll);
  const systemProxyAvailable = Boolean(await settingsCache.getScraperProxy());
  const proxyAllowed = domainConfig?.use_proxy_http !== false;

  if (standardHttpRan && challengeReason && !alreadyUsedHttpProxy && systemProxyAvailable && proxyAllowed) {
    try {
      extractionSteps.push(`Request | HTTP | Direct request blocked (${challengeReason}). Retrying with HTTP Proxy before browser fallback.`);
      const proxiedConfig = { ...(domainConfig || {}), use_proxy_http: true } as RetailerConfig;
      const proxiedHtml = await acquireStandardHtml({
        url,
        domain,
        domainConfig: proxiedConfig,
        extractionSteps,
        requestId,
        strictProxy: true
      });
      if (proxiedHtml) {
        const proxied$ = load(proxiedHtml);
        const proxiedChallenge = detectBotChallenge(proxiedHtml, proxied$);
        if (!proxiedChallenge) {
          const proxiedMaintenance = detectSiteMaintenance(proxiedHtml, proxied$);
          if (proxiedMaintenance) {
            html = proxiedHtml;
            $ = proxied$;
            challengeReason = null;
            maintenanceReason = proxiedMaintenance;
            extractionSteps.push(`Request | Maintenance | ${proxiedMaintenance} (via HTTP Proxy)`);
          } else {
            html = proxiedHtml;
            $ = proxied$;
            challengeReason = null;
            learnedFlags = { ...learnedFlags, use_proxy_http: true };
            extractionSteps.push(`Request | HTTP | Success via HTTP Proxy. Learned use_proxy_http = true.`);
            checkSoft404($, html, extractionSteps);
          }
        } else {
          extractionSteps.push(`Request | HTTP | Blocked even with HTTP Proxy (${proxiedChallenge}). Escalating.`);
        }
      }
    } catch (e) {
      if (e instanceof PageNotAvailableError || e instanceof SiteMaintenanceError) {
        throw e;
      } else if (e instanceof BotChallengeError) {
        challengeReason = e.message;
      } else {
        const message = e instanceof Error ? e.message : String(e);
        logger.warn(`Scraper | HTTP Proxy Retry | Failed: ${message}`, 'Scraper');
      }
    }
  }

  // --- Attempt 3: Dynamic Fallback (if blocked and no config exists) ---
  if (challengeReason && !usedRemoteFallback && !domainConfig) {
    const fallbackResult = await handleAcquisitionFallback({
      url,
      domain,
      productId,
      extractionSteps,
      challengeReason
      // No retailer override to pass: this branch only runs when the domain has
      // no config, so the system default is the right identity -- and is the
      // one the HTTP attempt just used.
    });

    if (fallbackResult) {
      if (!fallbackResult.challengeReason && fallbackResult.html) {
        const fallbackMaintenance = detectSiteMaintenance(fallbackResult.html, fallbackResult.$);
        if (fallbackMaintenance) {
          extractionSteps.push(`Request | Maintenance | ${fallbackMaintenance} (via Fallback)`);
          return {
            ...fallbackResult,
            learnedFlags: {},
            maintenanceReason: fallbackMaintenance,
            usedRemoteFallback: true
          };
        }
      }
      return {
        ...fallbackResult,
        maintenanceReason: null,
        usedRemoteFallback: true
      };
    }
    // Deliberately no `learnedFlags = { use_browser_scraper: true }` here.
    // Reaching this line means the browser fallback produced nothing -- most
    // often because the remote scraper is not configured at all, in which case
    // `fetchBrowserHtml` returns '' without ever opening a browser. A fallback
    // that failed is not evidence that the browser is what this domain needs,
    // and persisting the flag on that non-evidence pinned the domain to a path
    // it could not take: HTTP was then skipped, Attempt 3 was gated off by the
    // now-existing config, and nothing cleared the flag. A transient 403 has to
    // stay self-healing on the next scrape.
  }

  return { html, $, challengeReason, maintenanceReason, usedRemoteFallback, learnedFlags };
}

function checkSoft404($: CheerioAPI, html: string, extractionSteps: string[]) {
  // 1. Check title for "not found" / "404" markers
  const title = $('title').text().trim().toLowerCase();
  const notFoundPatterns = [
    'product not found',
    'page not found',
    '404 not found',
    '404 error',
    'item not found',
    'not found'
  ];
  
  if (title) {
    for (const pattern of notFoundPatterns) {
      if (title === pattern || (pattern !== 'not found' && title.includes(pattern))) {
        extractionSteps.push(`Soft-404 | Title match: "${title}" contains "${pattern}"`);
        throw new PageNotAvailableError(`Soft 404: Title matches "${pattern}"`, 'soft_404_title');
      }
    }
  }

  // 2. Check meta robots noindex (as a strong signal of soft 404 / deactivated page)
  const robots = $('meta[name="robots"]').attr('content')?.toLowerCase() || '';
  if (robots.includes('noindex') || robots === 'none') {
    const hasPriceMeta = $('meta[itemprop="price"], meta[itemprop="lowPrice"], [itemprop="price"], [itemprop="lowPrice"], meta[property="product:price:amount"], meta[property="og:price:amount"]').length > 0;
    
    let hasJsonLdProduct = false;
    $('script').each((_, el) => {
      if (!isJsonLdScript($, el)) return;
      try {
        const text = $(el).html();
        if (
          text &&
          (text.includes('"Product"') ||
            text.includes('"ProductGroup"') ||
            text.includes('"Offer"') ||
            text.includes('"price"'))
        ) {
          hasJsonLdProduct = true;
        }
      } catch (e) {}
    });

    if (!hasPriceMeta && !hasJsonLdProduct) {
      extractionSteps.push(`Soft-404 | Robots meta tag contains noindex: "${robots}"`);
      throw new PageNotAvailableError(`Soft 404: Robots meta tag contains noindex (${robots})`, 'soft_404_noindex');
    } else {
      extractionSteps.push(`Soft-404 | Robots meta has noindex but page has valid product/price metadata. Skipping robots check.`);
    }
  }

  // 3. Check for specific page content or elements commonly indicating not found
  const soft404Selectors = [
    '.error-404',
    '.product-not-found',
    '.no-results',
    '#not-found',
    '.page-not-found'
  ];
  for (const selector of soft404Selectors) {
    if ($(selector).length > 0) {
      extractionSteps.push(`Soft-404 | Found error selector: "${selector}"`);
      throw new PageNotAvailableError(`Soft 404: Found error element "${selector}"`, 'soft_404_element');
    }
  }
}
