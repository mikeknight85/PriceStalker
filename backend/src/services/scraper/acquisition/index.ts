import { load, type CheerioAPI } from 'cheerio';
import { logger } from '../../../utils/system/logger';
import { settingsCache } from '../../../utils/cache';
import {
  detectBotChallenge,
  detectSiteMaintenance,
  hasStructuredPrice,
  isImpitAvailable,
  PageNotAvailableError,
  SiteMaintenanceError
} from '../transport';
import { RetailerConfig } from '../../../models';

import { acquireRemoteHtml } from './remote';
import { acquireStandardHtml, BotChallengeError } from './standard';
import { acquireImpitHtml } from './impit';
import { handleAcquisitionFallback } from './fallback';
import { isJsonLdScript } from '../extractors/jsonld-utils';

export interface LearnedAcquisitionFlags {
  use_browser_scraper?: boolean;
  use_impersonated_http?: boolean;
  use_proxy_http?: boolean;
  use_proxy_browser?: boolean;
}

export interface AcquisitionOptions {
  url: string;
  domain: string;
  domainConfig?: RetailerConfig;
  productId?: number;
  extractionSteps: string[];
  requestId?: string;
}

/** A page impit fetched that shows no structured price, so it may be a JavaScript shell. */
export interface UnprovenPage {
  html: string;
  /** What the page would teach if a price turns out to be extractable from it. */
  learnedFlags: LearnedAcquisitionFlags;
}

export interface AcquisitionResult {
  html: string;
  $: CheerioAPI;
  challengeReason: string | null;
  maintenanceReason?: string | null;
  usedRemoteFallback: boolean;
  /** The browser scraper was called, whatever came of it. */
  askedBrowser: boolean;
  learnedFlags: LearnedAcquisitionFlags;
  /** Set when `html` came from the browser because this page looked like a shell. */
  unprovenPage?: UnprovenPage;
}

export async function acquireHtml(options: AcquisitionOptions): Promise<AcquisitionResult> {
  const { url, domain, domainConfig, productId, extractionSteps, requestId } = options;
  let html = '';
  let learnedFlags: LearnedAcquisitionFlags = {};
  let challengeReason: string | null = null;
  let maintenanceReason: string | null = null;
  let usedRemoteFallback = false;
  let askedBrowser = false;

  const useBrowserScraper = domainConfig?.use_browser_scraper || false;
  const impitAvailable = await isImpitAvailable();
  const useImpersonatedHttp = !useBrowserScraper && Boolean(domainConfig?.use_impersonated_http);
  let impitPrimaryRan = false;

  // Set when the retailer asks for the browser scraper but this install has no
  // `remote_scraper_url`, or its master switch is off. The remote scraper is optional, so that is a
  // configuration gap rather than a scrape failure: HTTP is still tried, which
  // is what stops a once-flagged domain from being pinned to a path that
  // cannot run. See `acquireRemoteHtml`.
  let remoteScraperUnavailable = false;

  // --- Attempt 1: Remote/Browser (if configured) ---
  if (useBrowserScraper) {
    usedRemoteFallback = true;
    learnedFlags = { use_browser_scraper: true };
    const remoteHtml = await acquireRemoteHtml(options);
    askedBrowser = remoteHtml !== null;
    if (remoteHtml === null) {
      remoteScraperUnavailable = true;
      usedRemoteFallback = false;
    } else if (remoteHtml) {
      html = remoteHtml;
    }
  }

  // --- Attempt 2: Primary HTTP (Impit when learned/configured, else Axios) ---
  if (!html && (!useBrowserScraper || remoteScraperUnavailable)) {
    try {
      if (useImpersonatedHttp && impitAvailable) {
        impitPrimaryRan = true;
        html = await acquireImpitHtml({
          url,
          domain,
          domainConfig,
          extractionSteps,
          requestId
        });
      } else {
        html = await acquireStandardHtml({
          url,
          domain,
          domainConfig,
          extractionSteps,
          requestId
        });
      }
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

  const standardHttpRan = !useBrowserScraper || remoteScraperUnavailable;
  const httpProxyAll = await settingsCache.getHttpProxyAll();
  const alreadyUsedHttpProxy = domainConfig?.use_proxy_http !== undefined && domainConfig?.use_proxy_http !== null
    ? domainConfig.use_proxy_http
    : (domainConfig?.use_proxy ? true : httpProxyAll);
  const systemProxyAvailable = Boolean(await settingsCache.getScraperProxy());
  const proxyAllowed = domainConfig?.use_proxy_http !== false;

  /**
   * Adopts HTML from a retry if it is not itself a challenge page, and returns
   * the challenge otherwise. Every retry goes through here so each applies the
   * same order: challenge, then maintenance, then soft 404. A maintenance page
   * is adopted but teaches nothing -- it is not evidence that the transport
   * which fetched it can read this retailer's product pages.
   *
   * `needsPrice` holds a page back from teaching for the same reason. impit
   * runs no JavaScript, so it can be let in and still get an empty shell, and a
   * config saved on that basis switches the browser fallback off for good. It
   * applies only without a config: with one there is no fallback to lose, and
   * the retailer's own selectors may be what finds the price.
   */
  const retry: { unproven: UnprovenPage | null; notFound: PageNotAvailableError | null } = {
    unproven: null,
    notFound: null
  };
  const adoptRetryHtml = (
    candidate: string,
    via: string,
    learned: LearnedAcquisitionFlags,
    successStep: string,
    needsPrice = false
  ): string | null => {
    const candidate$ = load(candidate);
    const candidateChallenge = detectBotChallenge(candidate, candidate$);
    if (candidateChallenge) return candidateChallenge;

    html = candidate;
    $ = candidate$;
    challengeReason = null;
    const candidateMaintenance = detectSiteMaintenance(candidate, candidate$);
    if (candidateMaintenance) {
      maintenanceReason = candidateMaintenance;
      extractionSteps.push(`Request | Maintenance | ${candidateMaintenance} (via ${via})`);
      return null;
    }
    if (needsPrice && !domainConfig && !hasStructuredPrice(candidate$)) {
      retry.unproven = { html: candidate, learnedFlags: learned };
      extractionSteps.push(`Request | ${via} | Page has no structured price; it may need JavaScript. Learned nothing.`);
      try {
        checkSoft404(candidate$, candidate, extractionSteps);
      } catch (e) {
        // "noindex and no product data" also describes a shell, so let the
        // browser look first. The other soft-404 signs are explicit.
        if (!(e instanceof PageNotAvailableError) || e.reason !== 'soft_404_noindex') throw e;
        retry.notFound = e;
      }
      return null;
    }
    learnedFlags = { ...learnedFlags, ...learned };
    extractionSteps.push(successStep);
    checkSoft404(candidate$, candidate, extractionSteps);
    return null;
  };

  // --- Attempt 2a: Impit Escalation on Axios block (same proxy mode) ---
  if (standardHttpRan && challengeReason && !impitPrimaryRan && impitAvailable) {
    try {
      extractionSteps.push(
        `Request | Impit | Standard HTTP blocked (${challengeReason}). Retrying with browser-impersonating HTTP.`
      );
      const impitHtml = await acquireImpitHtml({
        url,
        domain,
        domainConfig,
        extractionSteps,
        requestId,
        strictProxy: alreadyUsedHttpProxy
      });
      if (impitHtml) {
        const impitChallenge = adoptRetryHtml(
          impitHtml,
          'Impit',
          { use_impersonated_http: true },
          `Request | Impit | Success. Learned use_impersonated_http = true.`,
          true
        );
        if (impitChallenge) {
          challengeReason = impitChallenge;
          extractionSteps.push(`Request | Impit | Blocked (${impitChallenge}). Escalating.`);
        }
      }
    } catch (e) {
      if (e instanceof PageNotAvailableError || e instanceof SiteMaintenanceError) {
        throw e;
      } else if (e instanceof BotChallengeError) {
        challengeReason = e.message;
      } else {
        const message = e instanceof Error ? e.message : String(e);
        logger.warn(`Scraper | Impit Retry | Failed: ${message}`, 'Scraper');
      }
    }
  }

  // --- Attempt 2a (reverse): Axios when the learned Impit transport is blocked ---
  // `use_impersonated_http` is learned from a single success and never cleared
  // automatically, and some sites refuse impit while serving Axios. Without this
  // a domain that stops accepting impit stays blocked until an admin notices:
  // it has a config by then, so the browser fallback below is off as well.
  if (standardHttpRan && challengeReason && impitPrimaryRan) {
    try {
      extractionSteps.push(
        `Request | HTTP | Impit blocked (${challengeReason}). Retrying with standard HTTP.`
      );
      const axiosHtml = await acquireStandardHtml({
        url,
        domain,
        domainConfig,
        extractionSteps,
        requestId,
        strictProxy: alreadyUsedHttpProxy
      });
      if (axiosHtml) {
        const axiosChallenge = adoptRetryHtml(axiosHtml, 'Standard HTTP', {}, `Request | HTTP | Success via standard HTTP.`);
        if (axiosChallenge) {
          extractionSteps.push(`Request | HTTP | Blocked (${axiosChallenge}). Escalating.`);
        }
      }
    } catch (e) {
      if (e instanceof PageNotAvailableError || e instanceof SiteMaintenanceError) {
        throw e;
      } else if (!(e instanceof BotChallengeError)) {
        const message = e instanceof Error ? e.message : String(e);
        logger.warn(`Scraper | Axios Retry | Failed: ${message}`, 'Scraper');
      }
    }
  }

  // --- Attempt 2b: HTTP Proxy Retry (Impit when available, else Axios) ---
  if (standardHttpRan && challengeReason && !alreadyUsedHttpProxy && systemProxyAvailable && proxyAllowed) {
    try {
      const proxiedConfig = { ...(domainConfig || {}), use_proxy_http: true } as RetailerConfig;
      if (impitAvailable) {
        extractionSteps.push(
          `Request | Impit | Direct request blocked (${challengeReason}). Retrying with Impit + HTTP Proxy before browser fallback.`
        );
        const proxiedHtml = await acquireImpitHtml({
          url,
          domain,
          domainConfig: proxiedConfig,
          extractionSteps,
          requestId,
          strictProxy: true
        });
        if (proxiedHtml) {
          const proxiedChallenge = adoptRetryHtml(
            proxiedHtml,
            'Impit + HTTP Proxy',
            { use_impersonated_http: true, use_proxy_http: true },
            `Request | Impit | Success via HTTP Proxy. Learned use_impersonated_http = true, use_proxy_http = true.`,
            true
          );
          if (proxiedChallenge) {
            challengeReason = proxiedChallenge;
            extractionSteps.push(`Request | Impit | Blocked even with HTTP Proxy (${proxiedChallenge}). Escalating.`);
          }
        }
      } else {
        extractionSteps.push(
          `Request | HTTP | Direct request blocked (${challengeReason}). Retrying with HTTP Proxy before browser fallback.`
        );
        const proxiedHtml = await acquireStandardHtml({
          url,
          domain,
          domainConfig: proxiedConfig,
          extractionSteps,
          requestId,
          strictProxy: true
        });
        if (proxiedHtml) {
          const proxiedChallenge = adoptRetryHtml(
            proxiedHtml,
            'HTTP Proxy',
            { use_proxy_http: true },
            `Request | HTTP | Success via HTTP Proxy. Learned use_proxy_http = true.`
          );
          if (proxiedChallenge) {
            extractionSteps.push(`Request | HTTP | Blocked even with HTTP Proxy (${proxiedChallenge}). Escalating.`);
          }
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

  // --- Attempt 3: Dynamic Fallback (if blocked, or let in to a possible shell, and no config exists) ---
  const { unproven, notFound } = retry;
  const fallbackReason = challengeReason || (unproven ? 'Page without a structured price' : null);
  if (fallbackReason && !usedRemoteFallback && !domainConfig) {
    askedBrowser = Boolean(await settingsCache.getRemoteScraperUrl());
    const fallbackResult = await handleAcquisitionFallback({
      url,
      domain,
      productId,
      extractionSteps,
      challengeReason: fallbackReason
      // No retailer override to pass: this branch only runs when the domain has
      // no config, so the system default is the right identity -- and is the
      // one the HTTP attempt just used.
    });

    if (unproven) {
      const browserPageUsable = fallbackResult
        && fallbackResult.html
        && !fallbackResult.challengeReason
        && !detectSiteMaintenance(fallbackResult.html, fallbackResult.$);
      if (browserPageUsable) {
        return { ...fallbackResult, maintenanceReason: null, usedRemoteFallback: true, askedBrowser, unprovenPage: unproven };
      }
      // No browser, or it did no better: the impit page is still the best one.
      if (notFound) throw notFound;
      extractionSteps.push('Scraper | Fallback | No usable browser page; keeping the Impit page');
      return { html, $, challengeReason, maintenanceReason, usedRemoteFallback, askedBrowser, learnedFlags };
    }

    if (fallbackResult) {
      if (!fallbackResult.challengeReason && fallbackResult.html) {
        const fallbackMaintenance = detectSiteMaintenance(fallbackResult.html, fallbackResult.$);
        if (fallbackMaintenance) {
          extractionSteps.push(`Request | Maintenance | ${fallbackMaintenance} (via Fallback)`);
          return {
            ...fallbackResult,
            learnedFlags: {},
            maintenanceReason: fallbackMaintenance,
            usedRemoteFallback: true,
            askedBrowser
          };
        }
      }
      return {
        ...fallbackResult,
        maintenanceReason: null,
        usedRemoteFallback: true,
        askedBrowser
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

  return { html, $, challengeReason, maintenanceReason, usedRemoteFallback, askedBrowser, learnedFlags };
}

export function checkSoft404($: CheerioAPI, html: string, extractionSteps: string[]) {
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
