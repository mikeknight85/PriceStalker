import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios, { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import * as impitTransport from '../../src/services/scraper/transport/impit';
import type { RetailerConfig } from '../../src/models';

/**
 * Whole scrapes of a retailer that answers Axios with 403 but lets impit in.
 *
 * impit cannot run JavaScript, so getting in is not the same as getting the
 * product. A saved config switches the browser fallback off, so counting an
 * empty JavaScript shell as a success stranded a new retailer without a price.
 * Acquisition, extraction and config learning are real here: the fault was in
 * how they combine, and no single one of them was wrong on its own.
 */
const state = vi.hoisted(() => ({
  config: null as Partial<RetailerConfig> | null,
  remoteUrl: 'http://scraper:5100/scrape' as string | null,
  proxy: null as string | null,
  upsert: vi.fn(async (config: unknown) => config),
}));

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, get: vi.fn(), post: vi.fn() } };
});

vi.mock('../../src/services/scraper/transport/impit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/scraper/transport/impit')>()),
  isImpitAvailable: vi.fn().mockResolvedValue(true),
  fetchImpitHtml: vi.fn(),
}));

vi.mock('../../src/models', () => ({
  retailerRepository: { upsert: state.upsert },
}));

vi.mock('../../src/services/domain/retailer/repositories/retailer-mutation.repository', () => ({
  retailerMutationRepository: { clearReAutoMap: vi.fn() },
}));

vi.mock('../../src/services/scraper/context', () => ({
  resolveScrapeContext: async () => ({ currency: 'AUD', locale: 'en-AU' }),
}));

vi.mock('../../src/utils/cache', () => {
  const values: Record<string, unknown> = {
    get: null,
    getAISettings: { ai_enabled: false, ai_verification_enabled: false, ai_auto_mapping_enabled: false },
    getPriceSelectors: ['.price'],
    getHttpProxyAll: false,
    getDefaultUserAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
    getDefaultReferrer: null,
    getBrowserDelay: 0,
    getBrowserTimeout: 60000,
  };
  const settingsCache = new Proxy({}, {
    get: (_target, key: string) => async () => {
      if (key === 'getRemoteScraperUrl') return state.remoteUrl;
      if (key === 'getScraperProxy' || key === 'getRemoteScraperProxy') return state.proxy;
      return key in values ? values[key] : [];
    },
  });
  return {
    settingsCache,
    configCache: { getConfig: async () => state.config, invalidate: vi.fn() },
    regionalMappingCache: { getLookupDomain: async () => 'shop.example' },
  };
});

const URL_UNDER_TEST = 'https://shop.example/products/kettle';
const SHELL = '<html><head><title>Shop</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
const JSON_LD = '<script type="application/ld+json">{"@type":"Product","name":"Kettle","offers":{"@type":"Offer","price":"49.95","priceCurrency":"AUD"}}</script>';
const STRUCTURED = `<html><head><title>Kettle</title>${JSON_LD}</head><body><h1>Kettle</h1></body></html>`;
/** Server-rendered, but only a CSS selector finds the price. */
const SELECTOR_ONLY = '<html><head><title>Kettle</title></head><body><main><h1>Kettle</h1><div class="price">$49.95</div></main></body></html>';
const CHALLENGE = '<html><head><title>Just a moment...</title></head><body></body></html>';

function axios403(): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() };
  return new AxiosError('Request failed with status code 403', 'ERR_BAD_REQUEST', config, undefined, {
    status: 403, statusText: 'Forbidden', data: '', headers: {}, config,
  });
}

function impitReturns(...pages: Array<string | number>) {
  for (const page of pages) {
    vi.mocked(impitTransport.fetchImpitHtml).mockResolvedValueOnce({
      status: typeof page === 'number' ? page : 200,
      body: typeof page === 'number' ? '' : page,
      finalUrl: URL_UNDER_TEST,
      browser: 'chrome',
    });
  }
}

const browserReturns = (html: string) =>
  vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { html } });

async function scrape() {
  const { scrapeProductWithVoting } = await import('../../src/services/scraper/orchestration/index');
  return scrapeProductWithVoting(URL_UNDER_TEST);
}

/** The transport flags of every retailer config this scrape saved. */
const savedFlags = () =>
  state.upsert.mock.calls.map(([config]) => {
    const { use_browser_scraper, use_impersonated_http, use_proxy_http } = config as Partial<RetailerConfig>;
    return {
      browser: Boolean(use_browser_scraper),
      impit: Boolean(use_impersonated_http),
      proxyHttp: Boolean(use_proxy_http),
    };
  });

describe('a retailer without a config that blocks Axios but not impit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(impitTransport.fetchImpitHtml).mockReset();
    vi.mocked(axios.post).mockReset();
    vi.mocked(axios.get).mockReset().mockImplementation(async () => { throw axios403(); });
    state.config = null;
    state.remoteUrl = 'http://scraper:5100/scrape';
    state.proxy = null;
  });

  it('goes on to the browser when impit gets a JavaScript shell, and learns the browser', async () => {
    impitReturns(SHELL);
    browserReturns(STRUCTURED);

    const result = await scrape();

    expect(result.price?.price).toBe(49.95);
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(savedFlags()).toEqual([{ browser: true, impit: false, proxyHttp: false }]);
    expect(result.learnedFlags).toEqual({ use_browser_scraper: true });
  });

  it('does the same when the shell came through the HTTP proxy', async () => {
    state.proxy = 'http://proxy.example:8080';
    impitReturns(403, SHELL);
    browserReturns(STRUCTURED);

    const result = await scrape();

    expect(result.price?.price).toBe(49.95);
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(savedFlags()).toEqual([{ browser: true, impit: false, proxyHttp: false }]);
  });

  it.each([
    ['an empty price element', '<html><head><title>Kettle</title></head><body><span itemprop="price"></span></body></html>'],
    ['a placeholder JSON-LD price', `<html><head><title>Kettle</title>${JSON_LD.replace('49.95', '0.00')}</head><body></body></html>`],
    ['a noindex tag', SHELL.replace('<title>', '<meta name="robots" content="noindex"><title>')],
  ])('treats a shell with %s as a shell', async (_label, shell) => {
    impitReturns(shell);
    browserReturns(STRUCTURED);

    const result = await scrape();

    expect(result.price?.price).toBe(49.95);
    expect(savedFlags()).toEqual([{ browser: true, impit: false, proxyHttp: false }]);
  });

  describe('when the browser cannot help with a shell', () => {
    const expectNothingLearned = (result: Awaited<ReturnType<typeof scrape>>) => {
      expect(result.html).toBe(SHELL);
      expect(result.failureReason).toBe('no_price_found');
      expect(result.learnedFlags).toEqual({});
      expect(state.upsert).not.toHaveBeenCalled();
    };

    it('returns the impit page and saves nothing if no browser is configured', async () => {
      state.remoteUrl = null;
      impitReturns(SHELL);
      expectNothingLearned(await scrape());
      expect(axios.post).not.toHaveBeenCalled();
    });

    it('returns the impit page and saves nothing if the browser fails', async () => {
      impitReturns(SHELL);
      vi.mocked(axios.post).mockRejectedValue(new Error('Navigation timeout'));
      expectNothingLearned(await scrape());
    });

    it('returns the impit page and saves nothing if the browser is challenged', async () => {
      impitReturns(SHELL);
      browserReturns(CHALLENGE);
      expectNothingLearned(await scrape());
    });
  });

  it.each([
    ['has no price either', '<html><head><title>Kettle</title></head><body><h1>Kettle</h1></body></html>'],
    ['is the home page', STRUCTURED.replace('<title>', '<link rel="canonical" href="https://shop.example/"><title>')],
  ])('learns nothing when the browser page %s', async (_what, html) => {
    impitReturns(SHELL);
    browserReturns(html);
    const result = await scrape();
    expect(result.price).toBeNull();
    expect(result.learnedFlags).toEqual({});
    expect(state.upsert).not.toHaveBeenCalled();
  });

  it('learns impit from a page with a structured price, without calling the browser', async () => {
    impitReturns(STRUCTURED);

    const result = await scrape();

    expect(result.price?.price).toBe(49.95);
    expect(axios.post).not.toHaveBeenCalled();
    expect(savedFlags()).toEqual([{ browser: false, impit: true, proxyHttp: false }]);
  });

  describe('when only a selector can find the price', () => {
    it('spends one browser call, then learns impit because the browser found nothing more', async () => {
      impitReturns(SELECTOR_ONLY);
      browserReturns(SELECTOR_ONLY);

      const result = await scrape();

      expect(result.priceCandidates.map(c => c.price)).toContain(49.95);
      expect(axios.post).toHaveBeenCalledTimes(1);
      expect(savedFlags()).toEqual([{ browser: false, impit: true, proxyHttp: false }]);
      expect(result.learnedFlags).toEqual({ use_impersonated_http: true });
    });

    it('keeps the price when the browser page does not have it', async () => {
      impitReturns(SELECTOR_ONLY);
      browserReturns(SHELL);

      const result = await scrape();

      expect(result.priceCandidates.map(c => c.price)).toContain(49.95);
      expect(result.name).toBe('Kettle');
      expect(result.html).toBe(SELECTOR_ONLY);
      expect(savedFlags()).toEqual([{ browser: false, impit: true, proxyHttp: false }]);
    });

    it('keeps the price, learning nothing, when there is no browser', async () => {
      state.remoteUrl = null;
      impitReturns(SELECTOR_ONLY);

      const result = await scrape();

      expect(result.priceCandidates.map(c => c.price)).toContain(49.95);
      expect(state.upsert).not.toHaveBeenCalled();
    });

    it('learns the browser when its page has a price the impit page lacks', async () => {
      impitReturns(SELECTOR_ONLY.replace('49.95', '5.00'));
      browserReturns(SELECTOR_ONLY);

      const result = await scrape();

      expect(result.priceCandidates.map(c => c.price)).toEqual([49.95]);
      expect(savedFlags()).toEqual([{ browser: true, impit: false, proxyHttp: false }]);
    });
  });

  it('leaves a retailer that already has a config alone: impit is learned and no browser is called', async () => {
    state.config = { domain: 'shop.example', status: 'OK', use_browser_scraper: false, use_impersonated_http: false };
    impitReturns(SHELL);

    await scrape();

    expect(axios.post).not.toHaveBeenCalled();
    expect(savedFlags()).toEqual([{ browser: false, impit: true, proxyHttp: false }]);
  });
});
