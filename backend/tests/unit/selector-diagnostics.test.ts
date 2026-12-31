import axios from 'axios';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  diagnoseSelectors,
  evaluateCachedHtml,
  evaluateSingleSelectorServerSide,
} from '../../src/services/scraper/diagnostics/selector-diagnostics';
import { RetailerConfig } from '../../src/models';
import { ScrapedProductWithVoting } from '../../src/types/scraper';

vi.mock('../../src/utils/cache', () => ({
  configCache: {
    getConfig: vi.fn().mockResolvedValue(null),
  },
  regionalMappingCache: {
    getLookupDomain: vi.fn().mockResolvedValue('example.com'),
  },
  settingsCache: {
    getPriceSelectors: vi.fn().mockResolvedValue(['.global-price']),
    getDealPriceSelectors: vi.fn().mockResolvedValue([]),
    getMemberPriceSelectors: vi.fn().mockResolvedValue([]),
    getOriginalPriceSelectors: vi.fn().mockResolvedValue([]),
    getPreOrderPriceSelectors: vi.fn().mockResolvedValue([]),
    getNameSelectors: vi.fn().mockResolvedValue(['h1']),
    getRetailerNameSelectors: vi.fn().mockResolvedValue([]),
    getImageSelectors: vi.fn().mockResolvedValue(['img.hero']),
    getGenericStockSelectors: vi.fn().mockResolvedValue([]),
    getGenericExclusionSelectors: vi.fn().mockResolvedValue(['.global-noise']),
    getGenericInStockPhrases: vi.fn().mockResolvedValue(['in stock']),
    getGenericOutOfStockPhrases: vi.fn().mockResolvedValue(['out of stock']),
    getGenericPreOrderPhrases: vi.fn().mockResolvedValue(['pre-order']),
    getGenericFulfillmentNegationPhrases: vi.fn().mockResolvedValue(['not available for pickup']),
    getAISettings: vi.fn().mockResolvedValue({}),
    getGlobalAISettings: vi.fn().mockResolvedValue({}),
    getSystemSettings: vi.fn().mockResolvedValue({}),
    get: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('../../src/services/scraper/context', () => ({
  resolveScrapeContext: vi.fn().mockResolvedValue({
    currency: 'USD',
    locale: 'en-US',
  }),
}));

const sampleHtml = `
<!doctype html>
<html>
  <body>
    <main>
      <h1>Gaming Mouse</h1>
      <div class="main-price">$49.99</div>
      <div class="secondary-price">$59.99</div>
      <div class="non-price-label">Call for quote</div>
      <div class="stock-label">Warehouse Ready</div>
      <div class="custom-excluded"><span class="excluded-price">$19.99</span></div>
      <div class="recommended-products"><span class="rec-price">$29.99</span></div>
    </main>
    <footer>
      <span class="footer-price">$9.99</span>
      <span class="global-price">$12.99</span>
    </footer>
  </body>
</html>
`;

function makeResult(overrides: Partial<ScrapedProductWithVoting> = {}): ScrapedProductWithVoting {
  return {
    name: 'Gaming Mouse',
    retailerName: 'Example',
    price: { price: 49.99, currency: 'USD' },
    imageUrl: null,
    url: 'https://example.com/mouse',
    stockStatus: 'in_stock',
    aiStatus: null,
    selectedMethod: 'custom-css',
    priceCandidates: [
      {
        price: 49.99,
        currency: 'USD',
        method: 'custom-css',
        selector: '.main-price',
        confidence: 0.9,
      },
      {
        price: 59.99,
        currency: 'USD',
        method: 'custom-css',
        selector: '.secondary-price',
        confidence: 0.9,
      },
    ],
    needsReview: false,
    ...overrides,
  };
}

describe('selector-diagnostics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reports winner, matched, parse_failed, pruned, no_match, invalid, and stored health', async () => {
    const storedConfig = {
      id: 1,
      domain: 'example.com',
      price_selectors: [
        '.main-price',
        '.secondary-price',
        '.non-price-label',
        '.excluded-price',
        '.rec-price',
        '.footer-price',
        '.missing-price',
        'div[invalid==syntax',
      ],
      exclusion_selectors: ['.custom-excluded', '.unused-exclusion'],
      stock_selectors: ['.stock-label'],
      selector_metadata: {
        selectors: {
          '.main-price': {
            match_count: 14,
            consecutive_failures: 0,
            last_matched_at: '2026-12-20T00:00:00.000Z',
          },
          '.missing-price': {
            match_count: 1,
            consecutive_failures: 8,
            last_matched_at: '2026-11-01T00:00:00.000Z',
          },
        },
      },
    } as unknown as RetailerConfig;

    const entries = await diagnoseSelectors({
      html: sampleHtml,
      url: 'https://example.com/mouse',
      effectiveConfig: storedConfig,
      storedConfig,
      result: makeResult(),
    });

    const bySelector = (sel: string, cat?: string) =>
      entries.find(e => e.selector === sel && (!cat || e.category === cat));

    const winner = bySelector('.main-price', 'price');
    expect(winner?.status).toBe('winner');
    expect(winner?.tier).toBe('retailer');
    expect(winner?.health?.match_count).toBe(14);

    const matched = bySelector('.secondary-price', 'price');
    expect(matched?.status).toBe('matched');

    const parseFailed = bySelector('.non-price-label', 'price');
    expect(parseFailed?.status).toBe('parse_failed');
    expect(parseFailed?.sampleValues).toEqual(['Call for quote']);

    const excluded = bySelector('.excluded-price', 'price');
    expect(excluded?.status).toBe('pruned');
    expect(excluded?.reason).toContain('Pruned by exclusion selector: .custom-excluded');

    const rec = bySelector('.rec-price', 'price');
    expect(rec?.status).toBe('pruned');
    expect(rec?.reason).toContain('recommendation or sponsored container');

    // Custom selectors in <footer> are preserved by getPreservedElements unless
    // inside RECOMMENDATION_CONTAINERS; a global/unconfigured selector in <footer> is pruned.
    const footer = bySelector('.footer-price', 'price');
    expect(footer?.status).toBe('matched');

    // The tester judges a selector as if it were saved, so it gets the same answer.
    const inFooter = await evaluateSingleSelectorServerSide({
      html: sampleHtml, url: 'https://example.com/mouse', selector: '.footer-price', effectiveConfig: null,
    });
    expect(inFooter.denoisedMatchCount).toBe(1);

    const missing = bySelector('.missing-price', 'price');
    expect(missing?.status).toBe('no_match');
    expect(missing?.health?.consecutive_failures).toBe(8);

    const invalid = bySelector('div[invalid==syntax', 'price');
    expect(invalid?.status).toBe('invalid');

    const stockFail = bySelector('.stock-label', 'stock');
    expect(stockFail?.status).toBe('parse_failed');
    expect(stockFail?.reason).toContain('did not match any stock phrase');

    const exclUsed = bySelector('.custom-excluded', 'exclusion');
    expect(exclUsed?.status).toBe('matched');
    expect(exclUsed?.rawMatchCount).toBe(1);
  });

  it('evaluates a single selector server-side with denoiser and price parsing', async () => {
    const ok = await evaluateSingleSelectorServerSide({
      html: sampleHtml,
      url: 'https://example.com/mouse',
      selector: '.main-price',
      effectiveConfig: null,
    });
    expect(ok.error).toBeNull();
    expect(ok.rawMatchCount).toBe(1);
    expect(ok.denoisedMatchCount).toBe(1);
    expect(ok.matches[0]?.parsedPrice).toEqual({ price: 49.99, currency: 'USD' });

    const pruned = await evaluateSingleSelectorServerSide({
      html: sampleHtml,
      url: 'https://example.com/mouse',
      selector: '.excluded-price',
      effectiveConfig: { exclusion_selectors: ['.custom-excluded'] },
    });
    expect(pruned.rawMatchCount).toBe(1);
    expect(pruned.denoisedMatchCount).toBe(0);
    expect(pruned.prunedReason).toContain('.custom-excluded');

    const bad = await evaluateSingleSelectorServerSide({
      html: sampleHtml,
      url: 'https://example.com/mouse',
      selector: 'div[bad==',
      effectiveConfig: null,
    });
    expect(bad.error).toContain('Invalid CSS selector');
  });

  const at = (price_selectors: string[], rest: object = {}) =>
    ({ id: 1, domain: 'example.com', price_selectors, ...rest }) as unknown as RetailerConfig;
  const url = 'https://example.com/mouse';

  it('calls a selector the winner only if its own match won', async () => {
    const html = '<main><h1>Mouse</h1><b class="a">$49.99</b><b class="b">$49.99</b></main>';
    const storedConfig = at(['.a', '.b']);
    const result = makeResult({
      priceCandidates: [{ price: 49.99, currency: 'USD', method: 'custom-css', selector: '.a', confidence: 0.9 }],
    });
    const entries = await diagnoseSelectors({ html, url, effectiveConfig: storedConfig, storedConfig, result });
    expect(entries.filter(e => e.category === 'price' && e.status === 'winner').map(e => e.selector)).toEqual(['.a']);
  });

  it('reads stock like the scraper: a pickup notice does not decide it', async () => {
    const html = '<main><h1>Mouse</h1><p class="s">Not available for pickup</p></main>';
    const storedConfig = at([], { stock_selectors: ['.s'] });
    const entries = await diagnoseSelectors({ html, url, effectiveConfig: storedConfig, storedConfig, result: makeResult({ stockStatus: 'unknown' }) });
    expect(entries.find(e => e.selector === '.s')).toMatchObject({ status: 'parse_failed', reason: expect.stringContaining('delivery or pickup') });
  });

  it('says that one invalid exclusion switches off all of them', async () => {
    const storedConfig = at(['.main-price'], { exclusion_selectors: ['.custom-excluded', 'div[bad=='] });
    const entries = await diagnoseSelectors({ html: sampleHtml, url, effectiveConfig: storedConfig, storedConfig, result: makeResult() });
    expect(entries.find(e => e.selector === 'div[bad==')).toMatchObject({ status: 'invalid', reason: expect.stringContaining('no exclusion selector is applied') });
    expect(entries.find(e => e.selector === '.custom-excluded')?.reason).toContain('Not applied');
  });

  it('stops a selector that would hold up the server', async () => {
    const html = `<main><p>${'a'.repeat(60)}!</p></main>`;
    const start = Date.now();
    await expect(evaluateSingleSelectorServerSide({ html, url, selector: '~(a+)+$~' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(evaluateCachedHtml({ html, url, storedConfig: null, draft: { price_selectors: ['~(a+)+$~'] } })).rejects.toMatchObject({ statusCode: 400 });
    expect(Date.now() - start).toBeLessThan(8000);
  }, 15_000);

  it('repeats the extraction with a draft, without any request', async () => {
    const get = vi.spyOn(axios, 'get');
    const head = vi.spyOn(axios, 'head');
    const html = '<main><h1>Mouse</h1><img class="hero" src="/m.jpg"><b class="old">$10.00</b><b class="new">$20.00</b></main>';
    const storedConfig = at(['.old']);

    const before = await evaluateCachedHtml({ html, url, storedConfig });
    expect(before.price?.price).toBe(10);
    const after = await evaluateCachedHtml({ html, url, storedConfig, draft: { price_selectors: ['.new'] } });
    expect(after.price?.price).toBe(20);
    expect(after.selectorDiagnostics.find(e => e.selector === '.new')).toMatchObject({ tier: 'override', status: 'winner' });
    expect(get).not.toHaveBeenCalled();
    expect(head).not.toHaveBeenCalled();
  });

  it('keeps a challenge page a challenge page, without a stock status', async () => {
    const res = await evaluateCachedHtml({
      html: '<main><h1>Just a moment</h1><p>out of stock</p></main>', url, storedConfig: null,
      blocked: { failureReason: 'bot_challenge', failureDetail: 'Cloudflare' },
    });
    expect(res).toMatchObject({ failureReason: 'bot_challenge', stockStatus: 'unknown', name: null });
  });
});
