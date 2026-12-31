import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { startTestServer } from '../helpers/test-server';

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  saveDebugHtml: vi.fn(() => '/debug_files/x.html'),
  cacheInspectedPage: vi.fn(() => 'session-1'),
  getInspectedPage: vi.fn(),
  getRetailerForUrl: vi.fn(),
  scrape: vi.fn(),
  diagnose: vi.fn(),
  evaluateHtml: vi.fn(),
  evaluateSelector: vi.fn(),
  axiosGet: vi.fn(),
  assertUrlIsSafe: vi.fn(),
}));

vi.mock('axios', () => ({ default: { get: mocks.axiosGet } }));
vi.mock('../../src/services/domain/system', () => ({ systemService: mocks }));
vi.mock('../../src/services/domain/retailer', () => ({ retailerService: mocks }));
vi.mock('../../src/services/scraper', () => ({
  scrapeProductWithVoting: mocks.scrape,
  diagnoseSelectors: mocks.diagnose,
  evaluateCachedHtml: mocks.evaluateHtml,
  evaluateSingleSelectorServerSide: mocks.evaluateSelector,
}));
vi.mock('../../src/services/scraper/transport/headers', () => ({ resolveUserAgent: async (ua?: string) => ua ?? 'default-agent' }));
vi.mock('../../src/utils/cache', () => ({ regionalMappingCache: { getLookupDomain: async () => 'example.com' } }));
vi.mock('../../src/utils/system/url-safety', () => ({ assertUrlIsSafe: mocks.assertUrlIsSafe }));

const URL_ = 'https://example.com/item';
const stored = { domain: 'example.com', price_selectors: ['.p'], re_auto_map: true, use_browser_scraper: true };

describe('Scrape Inspector routes (/api/admin/debug)', () => {
  let server: Server;
  let baseUrl: string;
  let tokenScopes: string[] | undefined;

  beforeEach(async () => {
    vi.clearAllMocks();
    tokenScopes = undefined;
    mocks.getSettings.mockResolvedValue({ debug_page_enabled: 'true' });
    mocks.assertUrlIsSafe.mockResolvedValue(undefined);
    mocks.getRetailerForUrl.mockResolvedValue(stored);
    mocks.diagnose.mockResolvedValue([]);
    mocks.scrape.mockResolvedValue({ url: URL_, price: { price: 5, currency: 'USD' }, html: '<p class="p">5</p>' });
    mocks.evaluateHtml.mockResolvedValue({ price: null, extractionSteps: ['a', 'b'], selectorDiagnostics: [], fromCache: true });
    mocks.getInspectedPage.mockImplementation((id: string) => (id === 'session-1' ? { url: URL_, html: '<p>cached</p>' } : null));

    const router = (await import('../../src/routes/admin/debug-inspect')).default;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      if (tokenScopes) Object.assign(req, { isSystemToken: true, tokenScopes });
      next();
    });
    app.use(router);
    ({ server, baseUrl } = await startTestServer(app));
  });

  afterEach(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  it('needs admin:write from an API token, for both routes', async () => {
    tokenScopes = ['mcp:extract'];
    expect((await post('/inspect', { url: URL_ })).status).toBe(403);
    expect((await post('/evaluate', { debugSessionId: 'session-1' })).status).toBe(403);
    tokenScopes = ['admin:write'];
    expect((await post('/inspect', { url: URL_ })).status).toBe(200);
  });

  it('is off while the debug page is off', async () => {
    mocks.getSettings.mockResolvedValue({ debug_page_enabled: 'false' });
    expect((await post('/inspect', { url: URL_ })).status).toBe(403);
    expect((await post('/evaluate', { debugSessionId: 'session-1' })).status).toBe(403);
    expect(mocks.scrape).not.toHaveBeenCalled();
  });

  it('scrapes as configured, with the option the product tracks', async () => {
    const res = await post('/inspect', { url: URL_, productId: 7, variant_id: 'v1', variant_options: ['Red'], variant_label: 'Red' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ debugSessionId: 'session-1', debugFileUrl: '/debug_files/x.html', resolvedDomain: 'example.com', storedConfig: { domain: 'example.com' } });
    const args = mocks.scrape.mock.calls[0]!;
    expect(args[6]).toBeUndefined();
    expect(args[7]).toBe(7);
    expect(args[8]).toMatchObject({ variantId: 'v1', variantOptions: ['Red'] });
  });

  it('never spends credits of a price source, whichever engine is chosen', async () => {
    await post('/inspect', { url: URL_ });
    await post('/inspect', { url: URL_, fetch: { engine: 'browser' } });
    expect(mocks.scrape.mock.calls.map(args => args[11])).toEqual([{ mode: 'stored' }, { mode: 'stored' }]);
  });

  it('remembers a challenge page as blocked when a price source answered for it', async () => {
    mocks.scrape.mockResolvedValue({
      url: URL_, price: { price: 5, currency: 'USD' }, html: '<p>Robot Check</p>', priceSourceOnly: 'asin', unavailableReason: 'bot_or_challenge',
    });
    await post('/inspect', { url: URL_ });
    expect(mocks.cacheInspectedPage).toHaveBeenLastCalledWith(expect.objectContaining({
      blocked: expect.objectContaining({ failureReason: 'bot_challenge', unavailableReason: 'bot_or_challenge' }),
    }));

    // Its page was read, so it is judged like any other.
    mocks.scrape.mockResolvedValue({ url: URL_, price: { price: 5, currency: 'USD' }, html: '<p>x</p>', priceSourceOnly: 'asin' });
    await post('/inspect', { url: URL_ });
    expect(mocks.cacheInspectedPage).toHaveBeenLastCalledWith(expect.objectContaining({ blocked: undefined }));
  });

  it('keeps the selectors of the retailer when the fetch is overridden, and never starts a re-map', async () => {
    await post('/inspect', { url: URL_, fetch: { engine: 'impersonated', use_proxy_http: true } });
    expect(mocks.scrape.mock.calls[0]![6]).toMatchObject({
      price_selectors: ['.p'], use_impersonated_http: true, use_browser_scraper: false, use_proxy_http: true, re_auto_map: false,
    });
  });

  it('refuses an unknown engine and a User-Agent that could inject headers', async () => {
    expect((await post('/inspect', { url: URL_, fetch: { engine: 'curl' } })).status).toBe(400);
    expect((await post('/inspect', { url: URL_, fetch: { engine: 'standard', user_agent: 'a\r\nX-Y: z' } })).status).toBe(400);
  });

  it('still answers when the audit fails', async () => {
    mocks.diagnose.mockRejectedValue(new Error('boom'));
    const res = await post('/inspect', { url: URL_ });
    expect(res.status).toBe(200);
    expect(res.body.selectorDiagnostics).toEqual([]);
  });

  describe('plain HTTP', () => {
    const fetchPlain = { url: URL_, fetch: { engine: 'plain' } };

    it('makes one request and no scrape', async () => {
      mocks.axiosGet.mockResolvedValue({ status: 200, headers: {}, data: '<p>x</p>' });
      const res = await post('/inspect', fetchPlain);
      expect(res.status).toBe(200);
      expect(res.body.html).toBe('<p>x</p>');
      expect(mocks.axiosGet).toHaveBeenCalledTimes(1);
      expect(mocks.scrape).not.toHaveBeenCalled();
    });

    it('checks where every redirect leads before it goes there', async () => {
      mocks.axiosGet.mockResolvedValue({ status: 302, headers: { location: 'http://169.254.169.254/' }, data: '' });
      mocks.assertUrlIsSafe.mockImplementation(async (url: string) => {
        if (url.includes('169.254')) throw Object.assign(new Error('blocked'), { statusCode: 400 });
      });
      expect((await post('/inspect', fetchPlain)).status).toBe(400);
      expect(mocks.axiosGet).toHaveBeenCalledTimes(1);
    });

    it('gives up on a redirect loop', async () => {
      mocks.axiosGet.mockResolvedValue({ status: 302, headers: { location: '/item' }, data: '' });
      expect((await post('/inspect', fetchPlain)).status).toBe(400);
      expect(mocks.axiosGet).toHaveBeenCalledTimes(6);
    });
  });

  describe('evaluate', () => {
    it('uses only the page that was fetched, whatever the request brings along', async () => {
      await post('/evaluate', { debugSessionId: 'session-1', html: '<p>mine</p>', url: 'http://localhost/', config: { price_selectors: [' .a ', '.a'] } });
      expect(mocks.evaluateHtml).toHaveBeenCalledWith(expect.objectContaining({ url: URL_, html: '<p>cached</p>', draft: { price_selectors: ['.a'] } }));
      expect((await post('/evaluate', { html: '<p>mine</p>', url: URL_ })).status).toBe(400);
      expect(mocks.scrape).not.toHaveBeenCalled();
      expect(mocks.axiosGet).not.toHaveBeenCalled();
    });

    it('takes selector lists only, within limits', async () => {
      const evaluate = async (config: unknown) => (await post('/evaluate', { debugSessionId: 'session-1', config })).status;
      expect(await evaluate({ use_browser_scraper: true })).toBe(400);
      expect(await evaluate({ price_selectors: '.a' })).toBe(400);
      expect(await evaluate({ price_selectors: Array(201).fill('.a') })).toBe(400);
      expect(await evaluate({ price_selectors: ['a'.repeat(2001)] })).toBe(400);
    });

    it('tests a single selector on top of the draft', async () => {
      mocks.evaluateSelector.mockResolvedValue({ selector: '.a' });
      const body = { debugSessionId: 'session-1', selector: '.a', category: 'stock', config: { exclusion_selectors: ['.x'] } };
      expect((await post('/evaluate', body)).status).toBe(200);
      expect(mocks.evaluateSelector).toHaveBeenCalledWith(expect.objectContaining({
        category: 'stock', effectiveConfig: expect.objectContaining({ price_selectors: ['.p'], exclusion_selectors: ['.x'] }),
      }));
      expect((await post('/evaluate', { ...body, category: 'constructor' })).status).toBe(400);
      expect((await post('/evaluate', { ...body, selector: 'a'.repeat(2001) })).status).toBe(400);
    });
  });
});
