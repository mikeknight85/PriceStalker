import { load, type CheerioAPI } from 'cheerio';
import type { BrowserRenderOutcome, ScrapedProductWithVoting } from '../../../types/scraper';
import type { VariantTarget } from '../../../types/variants';
import { settingsCache } from '../../../utils/cache';
import { checkSoft404 } from '../acquisition';
import { acquireRemoteHtml } from '../acquisition/remote';
import { detectBotChallenge, detectSiteMaintenance } from '../transport';
import { runExtractionPhase } from './extraction';

/**
 * Reading a page with the browser while adding a product, because HTTP returned
 * it without a price and it looks like it is built in the browser (issue #306).
 *
 * Tried once, and only for a retailer nothing is known about: what it teaches,
 * `use_browser_scraper`, applies to every product of that retailer.
 */

interface PageAddress {
  host: string;
  /** Last part of the path. Shops put categories and languages before it, and leave them out again. */
  leaf: string;
  params: URLSearchParams;
}

function addressOf(url: string | undefined, base: string): PageAddress | null {
  if (!url?.trim()) return null;
  try {
    const { hostname, pathname, searchParams } = new URL(url.trim(), base);
    const leaf = decodeURIComponent(pathname).toLowerCase().split('/').filter(Boolean).pop() ?? '';
    return { host: hostname.toLowerCase().replace(/^www\./, ''), leaf, params: searchParams };
  } catch {
    return null;
  }
}

const statedAddress = ($: CheerioAPI, base: string) =>
  addressOf($('link[rel="canonical"]').attr('href') || $('meta[property="og:url"]').attr('content'), base);

function sameAddress(stated: PageAddress, wanted: PageAddress): boolean {
  return stated.host === wanted.host
    && stated.leaf === wanted.leaf
    // Shared parameters must agree: `/product?id=5` is not `/product?id=6`.
    && [...stated.params].every(([key, value]) => !wanted.params.has(key) || wanted.params.get(key) === value);
}

/**
 * What the rendered page says about its own address: that of the page asked
 * for, another one (a home page, a consent page), or nothing useful. Many
 * JavaScript shops ship one fixed address with every page; if HTTP already
 * showed it, it says nothing about where the browser ended up.
 */
export function pageAddressVerdict(url: string, http$: CheerioAPI, browser$: CheerioAPI): 'same' | 'other' | 'unknown' {
  const wanted = addressOf(url, url);
  const stated = statedAddress(browser$, url);
  if (!wanted || !stated) return 'unknown';
  if (sameAddress(stated, wanted)) return 'same';
  const before = statedAddress(http$, url);
  if (!before || !sameAddress(stated, before)) return 'other';
  // The same address as HTTP gave. A home page address is the fixed one; any
  // other is where the shop's own redirect leads.
  return before.leaf ? 'same' : 'unknown';
}

const significantWords = (text: string) =>
  text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 3);

/** Whether the address asked for spells out the product's name, as most shops' do. */
function isNamedInUrl(name: string | null | undefined, url: string): boolean {
  const words = new Set(significantWords(name ?? ''));
  if (words.size === 0) return false;
  const { pathname, search, hash } = new URL(url);
  let address = pathname + search + hash;
  try { address = decodeURIComponent(address); } catch { /* not encoded after all */ }
  const inUrl = new Set(significantWords(address));
  const shared = [...words].filter(word => inUrl.has(word)).length;
  return shared >= Math.min(2, words.size);
}

/**
 * Whether the browser showed the product page asked for. A consent page, a home
 * page or a category can show prices too, so this needs evidence, not merely
 * the absence of a contradiction.
 */
export function isRequestedPage(url: string, http$: CheerioAPI, browser$: CheerioAPI, browser: ScrapedProductWithVoting): boolean {
  const { pathname, search, hash } = new URL(url);
  if (pathname === '/' && !search && !hash) return false;
  const verdict = pageAddressVerdict(url, http$, browser$);
  if (verdict !== 'unknown') return verdict === 'same';
  return isNamedInUrl(browser.name, url)
    || browser.priceCandidates.some(c => c.method === 'json-ld' || c.method === 'schema-microdata');
}

export interface BrowserRenderContext {
  url: string;
  userId?: number;
  requestId?: string;
  domain: string;
  httpHtml: string;
  currencyHint: string | null;
  localeHint: string;
  variantTarget?: VariantTarget;
  extractionSteps: string[];
}

export interface RenderedPage {
  html: string;
  $: CheerioAPI;
  result: ScrapedProductWithVoting;
  currencyHint: string | null;
  localeHint: string;
}

/** The page is returned only with `found`. Everything else leaves the scrape as HTTP made it. */
export async function renderForPrice(
  context: BrowserRenderContext
): Promise<{ outcome: BrowserRenderOutcome; page?: RenderedPage }> {
  const { url, userId, requestId, domain, httpHtml, currencyHint, localeHint, variantTarget, extractionSteps } = context;
  const conclude = (outcome: BrowserRenderOutcome, step: string) => {
    extractionSteps.push(`Scraper | Browser | ${step}`);
    return { outcome };
  };

  if (!(await settingsCache.getRemoteScraperUrl())) {
    return await settingsCache.isBrowserScraperOff()
      ? conclude('switched_off', 'Page needs JavaScript, but the Browser Scraper is switched off for the whole system')
      : conclude('no_url', 'Page needs JavaScript, but no Browser Scraper URL is set');
  }
  if ((await settingsCache.get('retailer_updates_disabled')) === 'true') {
    return conclude('updates_disabled', 'Page needs JavaScript, but automatic retailer updates are disabled');
  }

  extractionSteps.push('Scraper | Browser | Page has no price and looks client-rendered; asking the browser scraper once');
  try {
    const html = await acquireRemoteHtml({ url, domain, requestId, extractionSteps });
    if (!html) return conclude('failed', 'Returned nothing; keeping the HTTP page');

    const obstacle$ = load(html);
    const obstacle = detectBotChallenge(html, obstacle$) || detectSiteMaintenance(html, obstacle$);
    if (obstacle) return conclude('blocked', `${obstacle}; keeping the HTTP page`);
    checkSoft404(obstacle$, html, extractionSteps);

    const $ = load(html);
    const result: ScrapedProductWithVoting = {
      name: null, price: null, imageUrl: null, url, stockStatus: 'unknown', aiStatus: null, priceCandidates: [], needsReview: false,
    };
    const steps: string[] = [];
    const hints = await runExtractionPhase(
      { url, userId, html, $, domainConfig: null, currencyHint, localeHint, variantTarget, extractionSteps: steps },
      result
    );
    const choice = result.variantChoice;
    const hasPrice = result.priceCandidates.length > 0
      || (choice?.by === 'user' && choice.resolution.status === 'matched');
    if (!hasPrice) return conclude('no_price', 'Page has no price there either; keeping the HTTP page');
    // `obstacle$`, because extraction removes parts of the page it works on.
    if (!isRequestedPage(url, load(httpHtml), obstacle$, result)) {
      return conclude('other_page', 'Not recognisably the product page; keeping the HTTP page');
    }
    extractionSteps.push('Scraper | Browser | Found the price; using this page', ...steps);
    return { outcome: 'found', page: { html, $, result, ...hints } };
  } catch (error) {
    return conclude('failed', `Failed (${error instanceof Error ? error.message : String(error)}); keeping the HTTP page`);
  }
}
