import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RetailerConfig } from '../../src/models';
import type { ScrapedProductWithVoting } from '../../src/types/scraper';
import type { VariantChoice } from '../../src/types/variants';

/** Asking the browser scraper for a stock status HTTP does not show (issue #391). */
const fake = vi.hoisted(() => ({ remoteUrl: 'http://scraper:5100' as string | null, updatesDisabled: null as string | null }));
const repo = vi.hoisted(() => ({
  learnBrowserStock: vi.fn(async () => true),
  resetBrowserStockMisses: vi.fn(async () => {}),
  recordBrowserStockMiss: vi.fn(async () => false),
}));
const acquireRemoteHtml = vi.hoisted(() => vi.fn());

vi.mock('../../src/models', () => ({ retailerRepository: repo }));
vi.mock('../../src/services/scraper/acquisition/remote', () => ({ acquireRemoteHtml }));
vi.mock('../../src/services/scraper/context', () => ({
  resolveScrapeContext: async () => ({ currency: 'AUD', locale: 'en-AU' }),
}));
vi.mock('../../src/utils/cache', async () => {
  const { CANONICAL_SELECTOR_ARRAYS: c } = await import('../../src/utils/system/cache/SettingsCache');
  const lists: Record<string, unknown> = {
    getGenericInStockPhrases: c.generic_in_stock_phrases,
    getGenericOutOfStockPhrases: c.generic_out_of_stock_phrases,
    getGenericPreOrderPhrases: c.generic_pre_order_phrases,
    getGenericFulfillmentNegationPhrases: c.generic_fulfillment_negation_phrases,
    getGenericStockSelectors: c.generic_stock_selectors,
    getGenericChallengePhrases: c.generic_challenge_phrases,
  };
  return {
    settingsCache: new Proxy({}, {
      get: (_t, key: string) => async () =>
        key === 'getRemoteScraperUrl' ? fake.remoteUrl : key === 'get' ? fake.updatesDisabled : lists[key] ?? [],
    }),
    configCache: { invalidate: vi.fn() },
  };
});

import {
  BROWSER_STOCK_MIN_GAP_MS,
  looksClientRendered,
  readBrowserStock,
  runBrowserStockPass,
  type BrowserStockContext,
} from '../../src/services/scraper/orchestration/browser-stock';

const SHELL = '<html><body><app-root ng-version="17.0.0"></app-root><script id="ng-state" type="application/json">{}</script></body></html>';
const page = (opts: { name?: string; availability?: string; body?: string } = {}) => {
  const { name = 'Mens Cotton Crew Tee', availability, body = '' } = opts;
  const ld = availability
    ? `<script type="application/ld+json">${JSON.stringify({
        '@type': 'Product', name, offers: { '@type': 'Offer', price: '10.00', priceCurrency: 'AUD', availability: `https://schema.org/${availability}` },
      })}</script>`
    : '';
  return `<html><head><title>${name}</title>${ld}</head><body><main><h1>${name}</h1>${body}</main></body></html>`;
};

const scraped = (over: Partial<ScrapedProductWithVoting> = {}): ScrapedProductWithVoting => ({
  name: 'Mens Cotton Crew Tee',
  price: { price: 10, currency: 'AUD' },
  imageUrl: 'https://shop.example/a.jpg',
  url: 'https://shop.example/p/1',
  stockStatus: 'unknown',
  stockUnknownReason: 'stock_not_found',
  aiStatus: null,
  priceCandidates: [{ price: 10, currency: 'AUD', method: 'custom-css', confidence: 0.9 }],
  needsReview: false,
  learnedFlags: {},
  ...over,
});

const config = (over: Partial<RetailerConfig> = {}) =>
  ({ domain: 'shop.example', browser_stock_mode: 'learned', browser_stock_misses: 0, ...over }) as RetailerConfig;

async function run(over: Partial<BrowserStockContext> = {}, result = scraped()) {
  await runBrowserStockPass({
    url: result.url, lookupDomain: 'shop.example', domainConfig: config(), mayLearn: false, html: SHELL, readByBrowser: false,
    currencyHint: 'AUD', localeHint: 'en-AU', request: {}, extractionSteps: [], ...over,
  }, result);
  return result;
}

/** The candidate of a price source (issue #352): not something the page showed. */
const FROM_API = { price: 10, currency: 'AUD', method: 'price-source' as const, confidence: 0.9 };
const FIRST = { domainConfig: null, mayLearn: true };
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

beforeEach(() => {
  vi.clearAllMocks();
  acquireRemoteHtml.mockReset().mockResolvedValue(page({ availability: 'InStock' }));
  repo.recordBrowserStockMiss.mockResolvedValue(false);
  fake.remoteUrl = 'http://scraper:5100';
  fake.updatesDisabled = null;
});

describe('looksClientRendered', () => {
  it.each([
    SHELL,
    '<script id="__NEXT_DATA__" type="application/json">{}</script>',
    '<div id="__nuxt"><p>x</p></div>',
    '<body><div id="root"></div></body>',
    '<script>window.__INITIAL_STATE__ = {}</script>',
  ])('recognises %s', html => expect(looksClientRendered(html)).toBe(true));

  it.each([
    page({ body: '<p>$10</p>' }),
    '<div id="root"><h1>Kettle</h1></div>',
    '<div id="approot-banner"></div>',
  ])('does not mistake %s', html => expect(looksClientRendered(html)).toBe(false));
});

describe('learning', () => {
  it('learns from a first scrape whose stock only the browser shows, changing nothing but the stock', async () => {
    const before = scraped();
    const result = await run(FIRST);
    expect(repo.learnBrowserStock).toHaveBeenCalledWith('shop.example');
    expect(result.browserStock).toMatchObject({ active: true, found: true, passedAt: expect.any(Date) });
    const { stockStatus, stockUnknownReason, browserStock, ...rest } = result;
    expect(stockStatus).toBe('in_stock');
    const { stockStatus: _s, stockUnknownReason: _r, ...untouched } = before;
    expect(rest).toEqual(untouched);
  });

  it.each<[string, Partial<BrowserStockContext>, Partial<ScrapedProductWithVoting>]>([
    ['the retailer is already configured', { domainConfig: config({ browser_stock_mode: null }) }, {}],
    ['an admin said no', { domainConfig: config({ browser_stock_mode: 'off' }), mayLearn: true }, {}],
    ['the page is plain HTML', { ...FIRST, html: page() }, {}],
    ['HTTP found no price', FIRST, { priceCandidates: [] }],
    ['only a price API gave a price', FIRST, { priceCandidates: [FROM_API] }],
    ['the page states a status we do not recognise', FIRST, { stockUnknownReason: 'stock_unrecognised' }],
    ['HTTP already knows the stock', FIRST, { stockStatus: 'out_of_stock' }],
    ['the browser already read the page', { ...FIRST, readByBrowser: true }, {}],
  ])('does not even ask when %s', async (_why, context, result) => {
    await run(context, scraped(result));
    expect(acquireRemoteHtml).not.toHaveBeenCalled();
  });

  it('respects the switch that stops retailer configs from being updated', async () => {
    fake.updatesDisabled = 'true';
    await run(FIRST);
    expect(acquireRemoteHtml).not.toHaveBeenCalled();
  });

  it('learns nothing from a loose phrase', async () => {
    acquireRemoteHtml.mockResolvedValue(page({ body: '<p>Available in three colours</p>' }));
    const result = await run(FIRST);
    expect(result.stockStatus).toBe('unknown');
    expect(repo.learnBrowserStock).not.toHaveBeenCalled();
  });
});

describe('a retailer that uses it', () => {
  it('runs again only after the gap, unless the user asked', async () => {
    expect(BROWSER_STOCK_MIN_GAP_MS).toBe(6 * 3_600_000);
    const recent = await run({ request: { lastPassAt: hoursAgo(5.9) } });
    expect(acquireRemoteHtml).not.toHaveBeenCalled();
    expect(recent.browserStock).toEqual({ active: true, found: false });

    await run({ request: { lastPassAt: hoursAgo(5.9), manual: true } });
    await run({ request: { lastPassAt: hoursAgo(6.1).toISOString() } });
    expect(acquireRemoteHtml).toHaveBeenCalledTimes(2);
  });

  it('does not take a price API as proof that the browser is on the product page', async () => {
    acquireRemoteHtml.mockResolvedValue(page({ name: 'Home', availability: 'InStock' }));
    expect((await run()).stockStatus).toBe('in_stock');
    expect((await run({}, scraped({ priceCandidates: [FROM_API] }))).stockStatus).toBe('unknown');
  });

  it('hands the retailer config over, so its proxy and User-Agent apply', async () => {
    const domainConfig = config({ use_proxy_browser: true, user_agent: 'X' });
    await run({ domainConfig });
    expect(acquireRemoteHtml).toHaveBeenCalledWith(expect.objectContaining({ domainConfig }));
  });

  it('never runs next to the full browser scraper, or without one', async () => {
    const full = await run({ domainConfig: config({ use_browser_scraper: true, browser_stock_mode: 'on' }) });
    expect(full.browserStock?.active).toBe(false);
    fake.remoteUrl = null;
    expect((await run()).browserStock?.active).toBe(false);
    expect(acquireRemoteHtml).not.toHaveBeenCalled();
  });

  it('counts a product page without a stock status, and stops being active at the limit', async () => {
    acquireRemoteHtml.mockResolvedValue(page());
    expect((await run()).browserStock).toMatchObject({ active: true, found: false });
    expect(repo.recordBrowserStockMiss).toHaveBeenCalledWith('shop.example', 3);
    repo.recordBrowserStockMiss.mockResolvedValue(true);
    expect((await run()).browserStock?.active).toBe(false);
  });

  it('does not count misses against a mode an admin set', async () => {
    acquireRemoteHtml.mockResolvedValue(page());
    await run({ domainConfig: config({ browser_stock_mode: 'on' }) });
    expect(repo.recordBrowserStockMiss).not.toHaveBeenCalled();
  });

  it('starts counting afresh after a pass that worked', async () => {
    await run();
    expect(repo.resetBrowserStockMisses).not.toHaveBeenCalled();
    await run({ domainConfig: config({ browser_stock_misses: 2 }) });
    expect(repo.resetBrowserStockMisses).toHaveBeenCalledWith('shop.example');
  });

  it.each<[string, () => unknown]>([
    ['an outage', () => acquireRemoteHtml.mockRejectedValue(new Error('timeout'))],
    ['a page reported gone', async () => {
      const { PageNotAvailableError } = await import('../../src/services/scraper/transport/errors');
      acquireRemoteHtml.mockRejectedValue(new PageNotAvailableError('gone', 'http_404'));
    }],
    ['a challenge', () => acquireRemoteHtml.mockResolvedValue('<html><head><title>Just a moment...</title></head><body>Verify you are human</body></html>')],
    ['a consent page', () => acquireRemoteHtml.mockResolvedValue(page({ name: 'Before you continue', body: '<button>Accept all</button>' }))],
    ['a home page with a buy button and the same price', () =>
      acquireRemoteHtml.mockResolvedValue(page({ name: 'Best Shop Online', body: '<span class="price">$10.00</span><button>Add to cart</button>' }))],
  ])('leaves the scrape alone after %s, and does not count it', async (_what, arrange) => {
    await arrange();
    const result = await run();
    const { browserStock, ...rest } = result;
    expect(rest).toEqual(scraped());
    expect(browserStock).toMatchObject({ active: true, found: false, passedAt: expect.any(Date) });
    expect(repo.recordBrowserStockMiss).not.toHaveBeenCalled();
  });

  it('keeps the result when the outcome cannot be saved', async () => {
    repo.resetBrowserStockMisses.mockRejectedValueOnce(new Error('db down'));
    expect((await run({ domainConfig: config({ browser_stock_misses: 1 }) })).stockStatus).toBe('in_stock');
  });
});

describe('readBrowserStock', () => {
  const read = (browser: Partial<ScrapedProductWithVoting>, over: Partial<Parameters<typeof readBrowserStock>[0]> = {}) =>
    readBrowserStock({ http: scraped(), browser: scraped(browser), hasVariantTarget: false, ...over });
  const evidence = (value: string, method: string, confidence: number, context = '') => ({ value, method, confidence, context });
  const button = evidence('in_stock', 'generic-phrases', 0.5, 'active-buy-button');

  it('believes structured data over a buy button that still works', () => {
    expect(read({ stockCandidates: [button, evidence('out_of_stock', 'json-ld', 0.99)] }))
      .toMatchObject({ outcome: 'found', status: 'out_of_stock' });
  });

  it.each([
    evidence('in_stock', 'generic-phrases', 0.5, 'generic-is-phrases'),
    evidence('out_of_stock', 'generic-phrases', 0.5, 'generic-oos-phrases'),
    evidence('in_stock', 'global-selector', 0.85, 'Check store availability'),
    evidence('unknown', 'json-ld', 0.1, 'Mystery'),
  ])('does not act on $method $context', candidate => {
    expect(read({ stockCandidates: [candidate] }).outcome).toBe('none');
  });

  it('accepts a buy button, but not against a known "out of stock"', () => {
    const stored = (storedStatus: 'out_of_stock' | 'in_stock') => read({ stockCandidates: [button] }, { storedStatus }).outcome;
    expect(read({ stockCandidates: [button] }).outcome).toBe('found');
    expect(stored('in_stock')).toBe('found');
    expect(stored('out_of_stock')).toBe('none');
  });

  it('takes only the tracked variant’s own status', () => {
    const stockCandidates = [evidence('in_stock', 'json-ld', 0.99)];
    const choice = (over: object): VariantChoice => ({
      by: 'user',
      resolution: { status: 'matched', strategy: 'schema', totalVariants: 2, matchedVariants: [], hasVariantPrice: true, stockStatus: 'out_of_stock', ...over },
    });
    const readVariant = (over: object) => read({ stockCandidates, variantChoice: choice(over) }, { hasVariantTarget: true });
    expect(readVariant({})).toMatchObject({ outcome: 'found', status: 'out_of_stock' });
    expect(readVariant({ status: 'no_match' }).outcome).toBe('inconclusive');
    expect(readVariant({ usesPageStock: true }).outcome).toBe('inconclusive');
    expect(readVariant({ stockStatus: 'unknown' }).outcome).toBe('none');
    expect(read({ stockCandidates }, { hasVariantTarget: true }).outcome).toBe('inconclusive');
  });
});
