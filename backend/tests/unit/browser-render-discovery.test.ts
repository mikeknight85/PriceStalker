import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { load } from 'cheerio';
import type { RetailerConfig } from '../../src/models';

/**
 * Adding a product whose page is built by JavaScript, at a retailer nothing is
 * known about (issue #306). Whole scrapes: only the downloads, the database and
 * the AI are not real.
 */
const state = vi.hoisted(() => ({
  config: null as Partial<RetailerConfig> | null,
  leftover: false,
  remoteUrl: 'http://scraper:5100/scrape' as string | null,
  off: false,
  updatesDisabled: null as string | null,
  upsert: vi.fn(async (config: unknown) => config),
  learnBrowserStock: vi.fn(async () => true),
}));

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, get: vi.fn(), post: vi.fn() } };
});
vi.mock('../../src/services/scraper/transport/impit', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isImpitAvailable: vi.fn().mockResolvedValue(false),
}));
vi.mock('../../src/models', () => ({
  retailerRepository: {
    upsert: state.upsert,
    isLeftover: async () => state.leftover,
    learnBrowserStock: state.learnBrowserStock,
  },
}));
vi.mock('../../src/services/domain/retailer/repositories/retailer-mutation.repository', () => ({
  retailerMutationRepository: { clearReAutoMap: vi.fn() },
}));
vi.mock('../../src/services/scraper/context', () => ({
  resolveScrapeContext: async () => ({ currency: 'AUD', locale: 'en-AU' }),
}));
vi.mock('../../src/utils/cache', async () => {
  const { CANONICAL_SELECTOR_ARRAYS: c } = await import('../../src/utils/system/cache/SettingsCache');
  const values: Record<string, unknown> = {
    getAISettings: { ai_enabled: false, ai_verification_enabled: false, ai_auto_mapping_enabled: false },
    getPriceSelectors: c.generic_price_selectors,
    getNameSelectors: c.generic_name_selectors,
    getGenericOutOfStockPhrases: c.generic_out_of_stock_phrases,
    getHttpProxyAll: false,
    getScraperProxy: null,
    getRemoteScraperProxy: null,
    getDefaultUserAgent: null,
    getDefaultReferrer: null,
    getBrowserDelay: 0,
    getBrowserTimeout: 60000,
  };
  return {
    settingsCache: new Proxy({}, {
      get: (_t, key: string) => async () => {
        if (key === 'getRemoteScraperUrl') return state.off ? null : state.remoteUrl;
        if (key === 'isBrowserScraperOff') return state.off;
        if (key === 'get') return state.updatesDisabled;
        return key in values ? values[key] : [];
      },
    }),
    configCache: { getConfig: async () => state.config, invalidate: vi.fn() },
    regionalMappingCache: { getLookupDomain: async () => 'shop.example' },
  };
});

import { scrapeProductWithVoting } from '../../src/services/scraper/orchestration';
import { isRequestedPage, pageAddressVerdict } from '../../src/services/scraper/orchestration/browser-render';
import { looksClientRendered } from '../../src/services/scraper/orchestration/browser-stock';

const PRODUCT_URL = 'https://shop.example/products/copper-kettle';
const HOME = '<link rel="canonical" href="https://shop.example/">';
const SHELL = '<html><head><title>Shop</title></head><body><div id="application_root"></div><script src="/app.js"></script></body></html>';
const page = (o: { title?: string; head?: string; body?: string } = {}) =>
  `<html><head><title>${o.title ?? 'Copper Kettle'}</title>${o.head ?? ''}</head><body><main><h1>${o.title ?? 'Copper Kettle'}</h1>${
    o.body ?? '<div class="product-price">$49.95</div>'}</main></body></html>`;

const http = (html: string) => vi.mocked(axios.get).mockResolvedValue({ status: 200, data: html, headers: {}, request: {} });
const browser = (html: string) => vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { html } });
const add = (isAdding = true) => scrapeProductWithVoting(
  PRODUCT_URL, 1, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { manual: true }, isAdding
);
const savedBrowserFlag = () =>
  state.upsert.mock.calls.some(([config]) => (config as Partial<RetailerConfig>).use_browser_scraper === true);

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { config: null, leftover: false, remoteUrl: 'http://scraper:5100/scrape', off: false, updatesDisabled: null });
  http(SHELL);
  browser(page());
});

describe('adding a product whose page needs JavaScript', () => {
  it('finds the price with one browser call and learns the browser', async () => {
    const result = await add();
    expect(result.price).toMatchObject({ price: 49.95, currency: 'AUD' });
    expect(result.name).toBe('Copper Kettle');
    expect(result.browserRender).toBe('found');
    // The stock is unknown and the page looked client-rendered, which without
    // the first call would have started the pass for the stock (#412).
    expect(result.stockStatus).toBe('unknown');
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(state.learnBrowserStock).not.toHaveBeenCalled();
    expect(result.learnedFlags).toEqual({ use_browser_scraper: true });
    expect(state.upsert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ domain: 'shop.example', use_browser_scraper: true, status: 'OK' })
    );
  });

  it('does not use the browser outside of adding', async () => {
    const result = await add(false);
    expect(result.failureReason).toBe('no_price_found');
    expect(axios.post).not.toHaveBeenCalled();
  });

  it.each([
    ['plain HTML', page({ body: '<p>Call us for a quote</p>' })],
    ['a shell that is sold out', SHELL.replace('</head>', '<script type="application/ld+json">{"@type":"Product","name":"Copper Kettle","offers":{"@type":"Offer","availability":"https://schema.org/OutOfStock"}}</script></head>')],
    ['a price already', SHELL.replace('</head>', '<script type="application/ld+json">{"@type":"Product","name":"Copper Kettle","offers":{"@type":"Offer","price":"49.95","priceCurrency":"AUD","availability":"https://schema.org/InStock"}}</script></head>')],
  ])('does not use the browser for %s', async (_what, html) => {
    http(html);
    await add();
    expect(axios.post).not.toHaveBeenCalled();
  });

  it.each([
    ['a challenge', '<html><head><title>Just a moment...</title></head><body>$49.95</body></html>', 'blocked'],
    ['a home page', page({ title: 'Shop', head: HOME }), 'other_page'],
    ['a consent page', page({ title: 'Before you continue', body: '<span class="price">$4.99</span><button>Accept all</button>' }), 'other_page'],
    ['a home page with structured prices', page({ title: 'Shop', head: `${HOME}<script type="application/ld+json">{"@type":"Product","name":"Toaster","offers":{"@type":"Offer","price":"20","priceCurrency":"AUD"}}</script>` }), 'other_page'],
    ['another product', page({ title: 'Toaster', head: '<link rel="canonical" href="https://shop.example/products/toaster">' }), 'other_page'],
    ['a page not found', page({ title: 'Page not found' }), 'failed'],
    ['the product without a price', page({ body: '<p>Coming in spring</p>' }), 'no_price'],
  ])('learns nothing from %s', async (_what, html, outcome) => {
    browser(html);
    const result = await add();
    expect(result.price).toBeNull();
    expect(result.browserRender).toBe(outcome);
    expect(result.learnedFlags?.use_browser_scraper).toBeUndefined();
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(state.upsert).not.toHaveBeenCalled();
  });

  it('learns nothing from a browser that fails, and does not hide the reason', async () => {
    vi.mocked(axios.post).mockRejectedValue(new Error('Navigation timeout'));
    const result = await add();
    expect(result).toMatchObject({ browserRender: 'failed', failureReason: 'no_price_found' });
    expect(savedBrowserFlag()).toBe(false);
  });

  it.each([
    ['the switch is off', { off: true }, 'switched_off'],
    ['there is no URL', { remoteUrl: null }, 'no_url'],
    ['retailers must not be updated', { updatesDisabled: 'true' }, 'updates_disabled'],
    ['the retailer is set up', { config: { domain: 'shop.example' } }, 'configured_retailer'],
  ])('does not call the browser when %s', async (_what, over, outcome) => {
    Object.assign(state, over);
    expect((await add()).browserRender).toBe(outcome);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('treats what a failed add left behind as no config at all', async () => {
    Object.assign(state, { config: { domain: 'shop.example', status: 'BLOCKED' }, leftover: true });
    const result = await add();
    expect(result.price?.price).toBe(49.95);
    expect(savedBrowserFlag()).toBe(true);
  });
});

describe('a retailer set to the browser while the switch is off', () => {
  beforeEach(() => Object.assign(state, { off: true, config: { domain: 'shop.example', use_browser_scraper: true } }));

  it.each([
    ['a shell', () => http(SHELL)],
    ['a page that says sold out', () => http(page({ body: '<p>Sold out</p>' }))],
    ['a challenge', () => http('<html><head><title>Just a moment...</title></head><body></body></html>')],
    ['a page that looks deleted', () => http('<html><head><title>Page not found</title></head><body></body></html>')],
    ['a timeout', () => vi.mocked(axios.get).mockRejectedValue(new Error('timeout of 20000ms exceeded'))],
  ])('takes nothing from %s, and names the switch', async (_what, arrange) => {
    arrange();
    const result = await add(false);
    expect(result).toMatchObject({
      price: null, stockStatus: 'unknown', needsReview: false,
      failureReason: 'browser_scraper_disabled', unavailableReason: 'browser_scraper_disabled',
    });
    expect(axios.post).not.toHaveBeenCalled();
    expect(state.upsert).not.toHaveBeenCalled();
  }, 30000);

  it('still records a price that HTTP does show', async () => {
    http(page());
    const result = await add(false);
    expect(result.price?.price).toBe(49.95);
    expect(result.unavailableReason).toBeUndefined();
  });
});

describe('recognising the page asked for', () => {
  const canonical = (href: string) => load(`<link rel="canonical" href="${href}">`);
  it.each([
    ['the same address', '', 'https://www.shop.example/products/copper-kettle/', 'same'],
    ['the same product without its category', '', '/copper-kettle', 'same'],
    ['no address', '', '', 'unknown'],
    ['one fixed address on every page', 'https://shop.example/', 'https://shop.example/', 'unknown'],
    ['where the shop redirects to', '/hardware/kettle-2', '/hardware/kettle-2', 'same'],
    ['the home page', '', 'https://shop.example/', 'other'],
    ['another shop', '', 'https://consent.example/products/copper-kettle', 'other'],
  ])('%s', (_what, before, after, verdict) => {
    expect(pageAddressVerdict(PRODUCT_URL, canonical(before), canonical(after))).toBe(verdict);
  });

  it('tells products apart by the parameters of their address', () => {
    const verdict = (href: string) => pageAddressVerdict('https://shop.example/product?id=5&lang=en', load(''), canonical(href));
    expect(verdict('/product?id=5')).toBe('same');
    expect(verdict('/product?id=6')).toBe('other');
  });

  it('never takes a home page for a product', async () => {
    const result = await add();
    expect(isRequestedPage('https://shop.example/', load(''), canonical('https://shop.example/'), result)).toBe(false);
  });

  it.each([SHELL, '<body><app-root></app-root></body>'])('recognises the shell %s', html => {
    expect(looksClientRendered(html)).toBe(true);
  });
});
