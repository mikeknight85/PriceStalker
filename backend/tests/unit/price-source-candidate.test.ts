import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ScrapedProductWithVoting } from '../../src/types/scraper';
import type { PriceSourceQuote } from '../../src/services/scraper/sources/types';

/**
 * How a price-source answer enters a scrape (issue #352): opt-in, one candidate
 * among the page's, never a verdict.
 */

const { fakeProvider, getKey } = vi.hoisted(() => {
  const provider = {
    id: 'asin',
    label: 'Asin',
    retailer: 'Amazon',
    website: 'https://www.asin.dev',
    supportsUrl: (url: string) => url.includes('/dp/'),
    fetchQuote: vi.fn(),
  };
  return { fakeProvider: provider, getKey: vi.fn() };
});

vi.mock('../../src/utils/cache', () => ({
  settingsCache: { getPriceSourceApiKey: (id: string) => getKey(id) },
}));

vi.mock('../../src/services/scraper/sources', () => ({
  getPriceSourceProvider: (id: string | null | undefined) => (id === 'asin' ? fakeProvider : null),
}));

import {
  startPriceSourceQuote,
  applyPriceSourceQuote,
  hasUsablePrice,
  PRICE_SOURCE_METHOD,
} from '../../src/services/scraper/orchestration/price-source';

const URL_OK = 'https://www.amazon.com/dp/B0B92YY65J';
const NOW = Date.parse('2026-12-11T12:00:00Z');
const now = () => NOW;

function quote(overrides: Partial<PriceSourceQuote> = {}): PriceSourceQuote {
  return {
    price: 25.99,
    currency: 'USD',
    name: null,
    imageUrl: null,
    stockStatus: 'in_stock',
    observedAt: '2026-12-11T10:00:00Z',
    detail: 'cheapest new offer 25.99',
    ...overrides,
  };
}

function emptyResult(): ScrapedProductWithVoting {
  return { name: null, price: null, imageUrl: null, url: URL_OK, stockStatus: 'unknown', aiStatus: null, priceCandidates: [], needsReview: false };
}

describe('startPriceSourceQuote is opt-in', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getKey.mockResolvedValue('test-key');
    fakeProvider.fetchQuote.mockResolvedValue(quote());
  });

  it('does nothing at all for a retailer without a source', async () => {
    expect(await startPriceSourceQuote(URL_OK, null, now)).toBeNull();
    expect(await startPriceSourceQuote(URL_OK, { price_source: null }, now)).toBeNull();
    // Not even a settings read: an unconfigured retailer behaves exactly as before.
    expect(getKey).not.toHaveBeenCalled();
    expect(fakeProvider.fetchQuote).not.toHaveBeenCalled();
  });

  it('ignores an id the registry does not know', async () => {
    expect(await startPriceSourceQuote(URL_OK, { price_source: 'gone' }, now)).toBeNull();
    expect(getKey).not.toHaveBeenCalled();
  });

  it('skips the call when no key is saved', async () => {
    getKey.mockResolvedValue(null);
    const outcome = await startPriceSourceQuote(URL_OK, { price_source: 'asin' }, now);
    expect(outcome?.quote).toBeNull();
    expect(outcome?.steps.join('\n')).toContain('no API key');
    expect(fakeProvider.fetchQuote).not.toHaveBeenCalled();
  });

  it('skips a URL the provider cannot identify', async () => {
    const outcome = await startPriceSourceQuote('https://www.amazon.com/s?k=x', { price_source: 'asin' }, now);
    expect(outcome?.quote).toBeNull();
    expect(fakeProvider.fetchQuote).not.toHaveBeenCalled();
  });

  it('turns an API error into a trace line, never a rejection', async () => {
    fakeProvider.fetchQuote.mockRejectedValue(Object.assign(new Error('Request failed'), {
      response: { status: 401, data: { error: { code: 'unauthorized', message: 'Bad key' } } },
    }));
    const outcome = await startPriceSourceQuote(URL_OK, { price_source: 'asin' }, now);
    expect(outcome?.quote).toBeNull();
    const trace = outcome!.steps.join('\n');
    expect(trace).toContain('HTTP 401 unauthorized');
    expect(trace).not.toContain('test-key');
  });

  it('drops a quote older than 48 hours', async () => {
    fakeProvider.fetchQuote.mockResolvedValue(quote({ observedAt: '2026-12-08T12:00:00Z' }));
    const outcome = await startPriceSourceQuote(URL_OK, { price_source: 'asin' }, now);
    expect(outcome?.quote).toBeNull();
    expect(outcome?.steps.join('\n')).toContain('older than 48 hours');
  });

  it('passes the key and the URL to the provider and keeps a fresh quote', async () => {
    const outcome = await startPriceSourceQuote(URL_OK, { price_source: 'asin' }, now);
    expect(fakeProvider.fetchQuote).toHaveBeenCalledWith(expect.objectContaining({ url: URL_OK, apiKey: 'test-key' }));
    expect(hasUsablePrice(outcome)).toBe(true);
  });
});

describe('applyPriceSourceQuote adds evidence, not a verdict', () => {
  const outcomeOf = (q: PriceSourceQuote | null) => ({ provider: fakeProvider, quote: q, steps: ['Price Source | Asin | asked'] });

  it('adds one price-source candidate and does not set the price itself', () => {
    const result = emptyResult();
    result.priceCandidates = [{ price: 26.49, currency: 'USD', method: 'custom-css', selector: '.a-offscreen', confidence: 0.9 }];
    const steps: string[] = [];
    const outcome = outcomeOf(quote());

    applyPriceSourceQuote(outcome, result, steps);
    applyPriceSourceQuote(outcome, result, steps); // Phase 4 re-run

    const sourced = result.priceCandidates.filter(c => c.method === PRICE_SOURCE_METHOD);
    expect(sourced).toEqual([expect.objectContaining({ price: 25.99, currency: 'USD', selector: 'asin' })]);
    expect(result.priceCandidates).toHaveLength(2);
    // Consensus decides; the source does not write the price.
    expect(result.price).toBeNull();
    // The provider's own trace lines are recorded once.
    expect(steps.filter(s => s === 'Price Source | Asin | asked')).toHaveLength(1);
  });

  it('adds no candidate without a price or a currency', () => {
    const result = emptyResult();
    applyPriceSourceQuote(outcomeOf(quote({ price: null })), result, []);
    applyPriceSourceQuote(outcomeOf(quote({ currency: null })), result, []);
    expect(result.priceCandidates).toHaveLength(0);
  });

  it('adopts its stock status only when the page left it unknown', () => {
    const unknown = emptyResult();
    applyPriceSourceQuote(outcomeOf(quote({ stockStatus: 'in_stock' })), unknown, []);
    expect(unknown.stockStatus).toBe('in_stock');

    const pageSaysOos = emptyResult();
    pageSaysOos.stockStatus = 'out_of_stock';
    applyPriceSourceQuote(outcomeOf(quote({ stockStatus: 'in_stock' })), pageSaysOos, []);
    expect(pageSaysOos.stockStatus).toBe('out_of_stock');
    expect(pageSaysOos.stockCandidates).toEqual([expect.objectContaining({ value: 'in_stock', method: PRICE_SOURCE_METHOD })]);
  });

  it('fills name and image only where the page found none', () => {
    const result = emptyResult();
    result.name = 'From the page';
    applyPriceSourceQuote(outcomeOf(quote({ name: 'From the API', imageUrl: 'https://img.example/a.jpg' })), result, []);
    expect(result.name).toBe('From the page');
    expect(result.imageUrl).toBe('https://img.example/a.jpg');
  });
});
