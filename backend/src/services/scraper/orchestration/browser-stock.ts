import { load } from 'cheerio';
import { retailerRepository, type RetailerConfig } from '../../../models';
import type { BrowserStockRequest, BrowserStockResult } from '../../../types/browser-stock';
import type { ScrapedProductWithVoting, StockStatus } from '../../../types/scraper';
import type { VariantTarget } from '../../../types/variants';
import { configCache, settingsCache } from '../../../utils/cache';
import { logger } from '../../../utils/system/logger';
import { acquireRemoteHtml } from '../acquisition/remote';
import { pricesMatch } from '../arbitrators/utils';
import { detectBotChallenge, detectSiteMaintenance } from '../transport';
import { runExtractionPhase } from './extraction';
import { PRICE_SOURCE_METHOD } from './price-source';

/**
 * Asking the browser scraper for the stock status, and nothing else (issue #391).
 *
 * Some shops send the price in their HTML and add the stock with JavaScript.
 * `use_browser_scraper` would fetch every check of such a shop with Chromium.
 * Here HTTP stays the way pages are read, and the browser fills the one gap.
 */

/** Least time between two passes for one listing. A check the user asked for ignores it. */
export const BROWSER_STOCK_MIN_GAP_MS = 6 * 60 * 60 * 1000;

/** Passes in a row that read the page but found no stock before a learned mode is dropped. */
export const BROWSER_STOCK_MAX_MISSES = 3;

const CLIENT_RENDERED = new RegExp(
  [
    'id=["\']?(?:ng-state|__NEXT_DATA__|__NUXT_DATA__|__nuxt|___gatsby)\\b',
    '\\bng-version=',
    '\\bdata-reactroot\\b',
    '__(?:NUXT|INITIAL_STATE|PRELOADED_STATE|APOLLO_STATE)__\\s*=',
    '<(?:div|main)\\b[^>]*\\sid=["\']?(?:root|app|application_root)(?=["\'\\s>])[^>]*>\\s*</',
    '<app-root\\b[^>]*>\\s*</app-root',
  ].join('|'),
  'i'
);

/** True for a page that finishes building itself in the browser. */
export function looksClientRendered(html: string): boolean {
  return CLIENT_RENDERED.test(html);
}

/** `inconclusive`: this was not, or not provably, the tracked product's page. */
export type BrowserStockReading =
  | { outcome: 'found'; status: StockStatus; via: string }
  | { outcome: 'none' | 'inconclusive'; why: string };

const words = (name: string | null | undefined) =>
  (name ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The prices the page itself showed. A price API's answer (issue #352) says nothing about the page. */
const pagePrices = (result: ScrapedProductWithVoting) => result.priceCandidates.filter(c => c.method !== PRICE_SOURCE_METHOD);

/**
 * Whether the browser ended up on the page HTTP read, rather than on a consent
 * screen, a home page or another product. Any price on a home page can happen to
 * be the same, so only the product's name or its structured price counts.
 */
function isSamePage(http: ScrapedProductWithVoting, browser: ScrapedProductWithVoting): boolean {
  const [a, b] = [words(http.name), words(browser.name)];
  const shorter = Math.min(a.length, b.length);
  if (shorter > 0 && a === b) return true;
  if (shorter >= 8 && (a.includes(b) || b.includes(a))) return true;
  return browser.priceCandidates.some(
    c => c.method === 'json-ld' && pagePrices(http).some(h => h.currency === c.currency && pricesMatch(h.price, c.price))
  );
}

/**
 * The page's own stock, from evidence strong enough to act on: structured data,
 * the retailer's own selectors, or a working buy button. Phrases anywhere on the
 * page and the loose global selectors are left out.
 */
function strongStockEvidence(browser: ScrapedProductWithVoting) {
  return (browser.stockCandidates ?? [])
    .filter(c => c.value && c.value !== 'unknown')
    .filter(c =>
      ['json-ld', 'schema.org', 'site-specific', 'pre-order-price-selector'].includes(c.method)
      || (c.method === 'generic-phrases' && c.context === 'active-buy-button')
    )
    .sort((a, b) => b.confidence - a.confidence)[0];
}

/** What a browser-rendered page says about the tracked product's stock. */
export function readBrowserStock(input: {
  http: ScrapedProductWithVoting;
  browser: ScrapedProductWithVoting;
  hasVariantTarget: boolean;
  storedStatus?: BrowserStockRequest['storedStatus'];
}): BrowserStockReading {
  const { http, browser, hasVariantTarget, storedStatus } = input;
  if (!isSamePage(http, browser)) return { outcome: 'inconclusive', why: 'not recognisably the product page' };

  const choice = browser.variantChoice;
  if (hasVariantTarget || (choice?.by === 'url' && browser.variantStrategy !== 'schema')) {
    // Only this variant's own status will do. The page's may be another's.
    const resolution = choice?.by === 'user' || choice?.by === 'url' ? choice.resolution : null;
    if (resolution?.status !== 'matched' || resolution.usesPageStock) {
      return { outcome: 'inconclusive', why: 'the tracked variant has no stock of its own there' };
    }
    const status = resolution.stockStatus ?? 'unknown';
    return status === 'unknown'
      ? { outcome: 'none', why: 'the tracked variant has no known status' }
      : { outcome: 'found', status, via: 'variant' };
  }

  const evidence = strongStockEvidence(browser);
  if (!evidence) return { outcome: 'none', why: 'no clear stock status' };
  // Some shops keep the button working on a sold-out product and say so only in
  // their structured data. When that data is late, the button must not turn
  // "out of stock" into a back-in-stock alert.
  if (evidence.context === 'active-buy-button' && storedStatus === 'out_of_stock') {
    return { outcome: 'none', why: 'only a buy button, which does not outweigh a stated "out of stock"' };
  }
  return { outcome: 'found', status: evidence.value as StockStatus, via: evidence.method };
}

export interface BrowserStockContext {
  url: string;
  userId?: number;
  productId?: number;
  requestId?: string;
  /** Where a learned mode is saved when there is no config yet. */
  lookupDomain: string;
  domainConfig: RetailerConfig | null;
  /** True on the first scrape of a retailer and on a re-map, the only times the mode is learned. */
  mayLearn: boolean;
  /** The page as HTTP returned it. */
  html: string;
  /** The browser scraper has already read this page. */
  readByBrowser: boolean;
  currencyHint: string | null;
  localeHint: string;
  variantTarget?: VariantTarget;
  request: BrowserStockRequest;
  extractionSteps: string[];
}

/**
 * Fills in `result.stockStatus` from one browser pass where HTTP left it unknown.
 *
 * Changes nothing else about the scrape: not the price, name, image or learned
 * flags. A pass that fails leaves the scrape as HTTP made it.
 */
export async function runBrowserStockPass(context: BrowserStockContext, result: ScrapedProductWithVoting): Promise<void> {
  const { domainConfig, request, extractionSteps } = context;
  const mode = domainConfig?.browser_stock_mode ?? null;
  const possible = !context.readByBrowser
    && !domainConfig?.use_browser_scraper
    && Boolean(await settingsCache.getRemoteScraperUrl());
  const enabled = possible && (mode === 'learned' || mode === 'on');
  const report: BrowserStockResult = { active: enabled, found: false };
  // Without a config nothing is known about the retailer, not even that it is off.
  if (domainConfig) result.browserStock = report;

  // A page that was not read says nothing about a gap in it.
  if (!possible || result.stockStatus !== 'unknown' || result.unavailableReason) return;

  const learning = !enabled
    && mode === null
    && context.mayLearn
    && result.stockUnknownReason === 'stock_not_found'
    && pagePrices(result).length > 0
    && looksClientRendered(context.html)
    && (await settingsCache.get('retailer_updates_disabled')) !== 'true';
  if (!enabled && !learning) return;

  if (enabled && !request.manual && request.lastPassAt) {
    const age = Date.now() - new Date(request.lastPassAt).getTime();
    if (age < BROWSER_STOCK_MIN_GAP_MS) {
      extractionSteps.push('Stock | Browser | Skipped, the last pass is recent; keeping the last known stock');
      return;
    }
  }

  result.browserStock = report;
  report.passedAt = new Date();
  const reading = await readInBrowser(context, result);
  if (!reading) return;

  extractionSteps.push(
    reading.outcome === 'found'
      ? `Stock | Browser | ${reading.status} (via ${reading.via})`
      : `Stock | Browser | No status: ${reading.why}`
  );
  if (reading.outcome === 'found') {
    result.stockStatus = reading.status;
    result.stockUnknownReason = undefined;
    report.found = true;
    report.active = true;
  }

  const domain = domainConfig?.domain ?? context.lookupDomain;
  try {
    if (learning) {
      if (reading.outcome !== 'found') return;
      if (await retailerRepository.learnBrowserStock(domain)) {
        extractionSteps.push('Retailer | Config | Learned to read the stock with the browser; HTTP stays in use for the rest');
      }
    } else if (reading.outcome === 'found') {
      if (!domainConfig?.browser_stock_misses) return;
      await retailerRepository.resetBrowserStockMisses(domain);
    } else if (reading.outcome === 'none' && mode === 'learned') {
      if (await retailerRepository.recordBrowserStockMiss(domain, BROWSER_STOCK_MAX_MISSES)) {
        report.active = false;
        extractionSteps.push(`Retailer | Config | ${BROWSER_STOCK_MAX_MISSES} browser passes in a row found no stock; no longer using them`);
        logger.info(`Retailer ${domain} | Browser stock passes turned off after ${BROWSER_STOCK_MAX_MISSES} without a status`, 'Scraper', {
          retailer_domain: domain,
        });
      }
    } else {
      return;
    }
    configCache.invalidate(domain);
  } catch (error) {
    logger.warn(`Retailer ${domain} | Could not save the outcome of a browser stock pass`, 'Scraper', { retailer_domain: domain, error });
  }
}

/** Null when no page came back that can be judged. */
async function readInBrowser(
  context: BrowserStockContext,
  http: ScrapedProductWithVoting
): Promise<BrowserStockReading | null> {
  const { url, userId, productId, requestId, lookupDomain, domainConfig, currencyHint, localeHint, variantTarget, request, extractionSteps } = context;
  extractionSteps.push('Stock | Browser | HTTP shows no stock; asking the browser scraper for it');
  try {
    const html = await acquireRemoteHtml({
      url,
      domain: domainConfig?.domain ?? lookupDomain,
      domainConfig: domainConfig ?? undefined,
      productId,
      requestId,
      extractionSteps,
    });
    if (!html) return null;

    const $ = load(html);
    const obstacle = detectBotChallenge(html, $) || detectSiteMaintenance(html, $);
    if (obstacle) {
      extractionSteps.push(`Stock | Browser | ${obstacle}; keeping the last known stock`);
      return null;
    }

    const browser: ScrapedProductWithVoting = {
      name: null, price: null, imageUrl: null, url, stockStatus: 'unknown', aiStatus: null, priceCandidates: [], needsReview: false,
    };
    await runExtractionPhase(
      // Its trace would read as if it were about the page the price came from.
      { url, userId, html, $, domainConfig, currencyHint, localeHint, variantTarget, extractionSteps: [] },
      browser
    );
    return readBrowserStock({ http, browser, hasVariantTarget: Boolean(variantTarget), storedStatus: request.storedStatus });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    extractionSteps.push(`Stock | Browser | Failed (${message}); keeping the last known stock`);
    return null;
  }
}

/**
 * The learning half on its own, for the admin's "Re-run Auto-Map", which reads a
 * page without scraping it.
 */
export async function learnBrowserStockFromPage(input: {
  url: string;
  html: string;
  config: RetailerConfig;
  readByBrowser: boolean;
  localeHint: string;
  extractionSteps: string[];
}): Promise<void> {
  const { url, html, config, readByBrowser, localeHint, extractionSteps } = input;
  if (config.browser_stock_mode || !looksClientRendered(html)) return;
  const currencyHint = config.currency_hint || null;
  const result: ScrapedProductWithVoting = {
    name: null, price: null, imageUrl: null, url, stockStatus: 'unknown', aiStatus: null, priceCandidates: [], needsReview: false,
  };
  await runExtractionPhase(
    { url, html, $: load(html), domainConfig: config, currencyHint, localeHint, extractionSteps: [] },
    result
  );
  await runBrowserStockPass({
    url, html, readByBrowser, currencyHint, localeHint, extractionSteps,
    lookupDomain: config.domain,
    domainConfig: config,
    mayLearn: true,
    request: { manual: true },
  }, result);
}
