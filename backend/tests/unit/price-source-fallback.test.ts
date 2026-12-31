import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as cheerio from 'cheerio';
import type { ScrapedProductWithVoting } from '../../src/types/scraper';

/**
 * The scrape orchestration with a price source configured (issue #352):
 *
 * - a page that cannot be fetched is answered from the source alone, through
 *   the normal consensus phase;
 * - a page that is gone stays gone, whatever the source says;
 * - a challenged page is still recorded as challenged for the retailer, even
 *   when the source supplies the price;
 * - a retailer without a source is untouched.
 */

const state = vi.hoisted(() => ({
  acquire: 'ok' as 'ok' | 'network' | 'gone' | 'challenge' | 'maintenance' | 'server-down',
  sourceConfigured: true,
  quotePrice: 25.99 as number | null,
  maintenanceChallenge: undefined as string | null | undefined,
  maintenanceCalled: false,
  restoreCalled: false,
  extractionCalled: false,
  verificationCalled: false,
  sourceOptions: undefined as unknown,
}));

vi.mock('../../src/services/scraper/orchestration/init', () => ({
  initScrapeSession: async () => ({
    domain: 'amazon.com',
    lookupDomain: 'amazon.com',
    urlLookup: 'amazon.com',
    domainConfig: { domain: 'amazon.com', price_selectors: ['.a-offscreen'], price_source: state.sourceConfigured ? 'asin' : null },
    globalAiSettings: { ai_auto_mapping_enabled: false },
    finalSkipAiExtraction: true,
    finalSkipAiVerification: true,
    currencyHint: 'USD',
    localeHint: 'en_US',
  }),
}));

vi.mock('../../src/services/scraper/acquisition', async () => {
  const { PageNotAvailableError } = await import('../../src/services/scraper/transport');
  return {
    acquireHtml: async () => {
      if (state.acquire === 'network') throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      if (state.acquire === 'gone') throw new PageNotAvailableError('Page returned 404', 'http_404');
      if (state.acquire === 'server-down') throw Object.assign(new Error('Request failed'), { response: { status: 503 } });
      const html = '<html><body>page</body></html>';
      return {
        html,
        $: cheerio.load(html),
        challengeReason: state.acquire === 'challenge' ? 'Amazon Captcha' : null,
        maintenanceReason: state.acquire === 'maintenance' ? 'Site Down Notice' : null,
        usedRemoteFallback: false,
        learnedFlags: {},
      };
    },
  };
});

vi.mock('../../src/services/scraper/orchestration/extraction', () => ({
  runExtractionPhase: async (_opts: unknown, result: ScrapedProductWithVoting) => {
    state.extractionCalled = true;
    if (state.acquire === 'ok') {
      result.priceCandidates = [{ price: 25.99, currency: 'USD', method: 'custom-css', selector: '.a-offscreen', confidence: 0.9 }];
    }
    if (state.acquire === 'challenge') {
      // What a challenge page looks like to the extractors.
      result.stockStatus = 'out_of_stock';
      result.name = 'Robot Check';
    }
    return { currencyHint: 'USD', localeHint: 'en_US' };
  },
}));

vi.mock('../../src/services/scraper/orchestration/price-source', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/scraper/orchestration/price-source')>();
  return {
    ...actual,
    startPriceSourceQuote: async (_url: string, config: { price_source?: string | null } | null, options: unknown) => {
      state.sourceOptions = options;
      if (!config?.price_source) return null;
      return {
        provider: { id: 'asin', label: 'Asin', retailer: 'Amazon', website: 'https://www.asin.dev', supportsUrl: () => true, fetchQuote: async () => null },
        quote: state.quotePrice === null ? null : { price: state.quotePrice, currency: 'USD', stockStatus: 'in_stock', observedAt: null, detail: 'faked' },
        steps: ['Price Source | Asin | faked'],
      };
    },
  };
});

vi.mock('../../src/services/scraper/orchestration/verification', () => ({
  runVerificationPhase: async () => {
    state.verificationCalled = true;
  },
}));

vi.mock('../../src/services/scraper/orchestration/maintenance', () => ({
  handleRetailerMaintenance: async (_config: unknown, challenge: string | null) => {
    state.maintenanceCalled = true;
    state.maintenanceChallenge = challenge;
    return null;
  },
  handleAutoMapping: async () => null,
  handleHeuristicAutoMapping: async () => null,
  handleRestoreStatus: async () => {
    state.restoreCalled = true;
  },
}));

vi.mock('../../src/utils/system/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));

async function scrape(preferred?: 'price-source') {
  const { scrapeProductWithVoting } = await import('../../src/services/scraper/orchestration/index');
  return scrapeProductWithVoting('https://www.amazon.com/dp/B0B92YY65J', 1, preferred, undefined, true, true, undefined, 42, undefined, undefined, undefined, { mode: 'stored' });
}

describe('scrape orchestration with a price source', () => {
  beforeEach(() => {
    state.acquire = 'ok';
    state.sourceConfigured = true;
    state.quotePrice = 25.99;
    state.maintenanceChallenge = undefined;
    state.maintenanceCalled = false;
    state.restoreCalled = false;
    state.extractionCalled = false;
    state.verificationCalled = false;
  });

  it('adds the source as a corroborating candidate when the page is read', async () => {
    const result = await scrape();
    expect(result.price).toEqual({ price: 25.99, currency: 'USD' });
    expect(result.priceCandidates.map(c => c.method).sort()).toEqual(['custom-css', 'price-source']);
    expect(state.extractionCalled).toBe(true);
    // The page's own method won, so this is an ordinary page price.
    expect(result.selectedMethod).toBe('custom-css');
    expect(result.priceSourceOnly).toBeUndefined();
    expect(state.sourceOptions).toEqual({ mode: 'stored' });
  });

  it('answers from the source alone when the page cannot be fetched', async () => {
    state.acquire = 'network';
    const result = await scrape();

    expect(result.price).toEqual({ price: 25.99, currency: 'USD' });
    expect(result.selectedMethod).toBe('price-source');
    expect(result.stockStatus).toBe('in_stock');
    expect(result.priceSourceOnly).toBe('asin');
    // The price does not hide that the page failed.
    expect(result.unavailableReason).toBe('connection_failure');
    expect(result.extractionSteps?.join('\n')).toContain('Page could not be read');
    // Nothing was read from the page, so nothing is judged from it.
    expect(state.extractionCalled).toBe(false);
    expect(state.maintenanceCalled).toBe(false);
    expect(state.restoreCalled).toBe(false);
    expect(state.verificationCalled).toBe(false);
  });

  it('keeps the existing failure handling when the source has no price either', async () => {
    state.acquire = 'network';
    state.quotePrice = null;
    const result = await scrape();

    expect(result.price).toBeNull();
    expect(result.unavailableReason).toBe('connection_failure');
    expect(result.extractionSteps?.join('\n')).toContain('Price Source | Asin | faked');
  });

  it('never revives a page that is gone', async () => {
    state.acquire = 'gone';
    const result = await scrape();

    expect(result.stockStatus).toBe('not_available');
    expect(result.failureReason).toBe('page_unavailable');
    expect(result.price).toBeNull();
  });

  it('still records the challenge for the retailer when the source supplies the price', async () => {
    state.acquire = 'challenge';
    const result = await scrape();

    expect(result.price).toEqual({ price: 25.99, currency: 'USD' });
    expect(result.failureReason).toBeUndefined();
    // Success-first is about the page: the API answer does not clear it.
    expect(state.maintenanceChallenge).toBe('Amazon Captcha');
    expect(result).toMatchObject({ priceSourceOnly: 'asin', unavailableReason: 'bot_or_challenge' });
    // Applied after the challenge page's own name and stock were discarded.
    expect(result).toMatchObject({ stockStatus: 'in_stock', name: null });
    expect(state.verificationCalled).toBe(false);
  });

  it.each(['maintenance', 'server-down'] as const)('does not use the source for a shop under maintenance (%s)', async (kind) => {
    state.acquire = kind;
    const result = await scrape();
    expect(result.price).toBeNull();
    expect(result.unavailableReason).toBe('site_maintenance');
  });

  it('marks its price as its own even for a user who picked it, when the page was not read', async () => {
    expect((await scrape('price-source')).priceSourceOnly).toBeUndefined();
    state.acquire = 'network';
    expect((await scrape('price-source')).priceSourceOnly).toBe('asin');
  });

  it('changes nothing for a retailer without a source', async () => {
    state.sourceConfigured = false;
    const result = await scrape();
    expect(result.priceCandidates.map(c => c.method)).toEqual(['custom-css']);

    state.acquire = 'network';
    const failed = await scrape();
    expect(failed.price).toBeNull();
    expect(failed.unavailableReason).toBe('connection_failure');
    expect(failed.extractionSteps?.join('\n') ?? '').not.toContain('Price Source');
  });
});
