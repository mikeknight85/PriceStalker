import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  diagnoseSelectors,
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
    expect(rec?.reason).toContain('recommendation/sponsored container');

    // Custom selectors in <footer> are preserved by getPreservedElements unless
    // inside RECOMMENDATION_CONTAINERS; a global/unconfigured selector in <footer> is pruned.
    const footer = bySelector('.footer-price', 'price');
    expect(footer?.status).toBe('matched');

    const prunedInFooter = await evaluateSingleSelectorServerSide({
      html: sampleHtml,
      url: 'https://example.com/mouse',
      selector: '.global-price',
      effectiveConfig: null,
    });
    expect(prunedInFooter.rawMatchCount).toBe(1);
    expect(prunedInFooter.denoisedMatchCount).toBe(0);
    expect(prunedInFooter.prunedReason).toContain('DOM denoiser');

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
});
