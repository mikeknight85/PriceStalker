import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ScrapedProductWithVoting } from '../../src/types/scraper';
import type { PriceSourceProvider, PriceSourceQuote } from '../../src/services/scraper/sources/types';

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

vi.mock('../../src/services/scraper/sources', async () => ({
  ...(await vi.importActual<object>('../../src/services/scraper/sources/health')),
  getPriceSourceProvider: (id: string | null | undefined) => (id === 'asin' ? fakeProvider : null),
}));

import {
  startPriceSourceQuote,
  applyPriceSourceQuote,
  PRICE_SOURCE_METHOD,
} from '../../src/services/scraper/orchestration/price-source';
import { clearPriceSourceError } from '../../src/services/scraper/sources/health';

const URL_OK = 'https://www.amazon.com/dp/B0B92YY65J';
const NOW = Date.parse('2026-12-11T12:00:00Z');
const now = () => NOW;
const ASIN = { price_source: 'asin' };
const start = (options = {}, url = URL_OK, target?: Parameters<typeof startPriceSourceQuote>[3], at = now) =>
  startPriceSourceQuote(url, ASIN, options, target, at);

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
    clearPriceSourceError('asin');
    getKey.mockResolvedValue('test-key');
    fakeProvider.fetchQuote.mockResolvedValue(quote());
  });

  it('does nothing at all for a retailer without a source', async () => {
    expect(await startPriceSourceQuote(URL_OK, null)).toBeNull();
    expect(await startPriceSourceQuote(URL_OK, { price_source: null })).toBeNull();
    // Not even a settings read: an unconfigured retailer behaves exactly as before.
    expect(getKey).not.toHaveBeenCalled();
    expect(fakeProvider.fetchQuote).not.toHaveBeenCalled();
  });

  it('ignores an id the registry does not know', async () => {
    expect(await startPriceSourceQuote(URL_OK, { price_source: 'gone' })).toBeNull();
    expect(getKey).not.toHaveBeenCalled();
  });

  it('skips the call when no key is saved', async () => {
    getKey.mockResolvedValue(null);
    const outcome = await start();
    expect(outcome?.quote).toBeNull();
    expect(outcome?.steps.join('\n')).toContain('no API key');
    expect(fakeProvider.fetchQuote).not.toHaveBeenCalled();
  });

  it('skips a URL the provider cannot identify', async () => {
    const outcome = await start({}, 'https://www.amazon.com/s?k=x');
    expect(outcome?.quote).toBeNull();
    expect(fakeProvider.fetchQuote).not.toHaveBeenCalled();
  });

  it('turns an API error into a trace line, never a rejection', async () => {
    fakeProvider.fetchQuote.mockRejectedValue(Object.assign(new Error('Request failed'), {
      response: { status: 401, data: { error: { code: 'unauthorized', message: 'Bad key' } } },
    }));
    const outcome = await start();
    expect(outcome?.quote).toBeNull();
    const trace = outcome!.steps.join('\n');
    expect(trace).toContain('HTTP 401 unauthorized');
    expect(trace).not.toContain('test-key');
  });

  it('says so when the answer took too long', async () => {
    fakeProvider.fetchQuote.mockRejectedValue(Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' }));
    expect((await start())!.steps.join('\n')).toContain('Request failed: No complete answer in time');
  });

  it('drops a quote that is old, undated, unpriced or in another currency', async () => {
    const refused = async (overrides: Partial<PriceSourceQuote>, options = {}) => {
      fakeProvider.fetchQuote.mockResolvedValue(quote(overrides));
      const outcome = await start(options);
      expect(outcome?.quote).toBeNull();
      return outcome!.steps.join('\n');
    };
    expect(await refused({ observedAt: '2026-12-10T05:59:00Z' })).toContain('last read 2026-12-10T05:59:00Z');
    expect(await refused({ observedAt: null })).toContain('at an unknown time');
    expect(await refused({ observedAt: 'yesterday' })).toContain('not used');
    await refused({ price: null });
    await refused({ currency: null });
    expect(await refused({}, { expectedCurrency: 'EUR' })).toContain('in USD while the product is tracked in EUR');
  });

  it('passes the key and the URL to the provider and keeps a fresh quote', async () => {
    const outcome = await start({ expectedCurrency: 'USD' });
    expect(fakeProvider.fetchQuote).toHaveBeenCalledWith({ url: URL_OK, apiKey: 'test-key', storedOnly: false });
    expect(outcome?.quote?.price).toBe(25.99);
  });

  it('asks for stored data only, or nothing, when told to', async () => {
    await start({ mode: 'stored' });
    expect(fakeProvider.fetchQuote).toHaveBeenCalledWith(expect.objectContaining({ storedOnly: true }));
    fakeProvider.fetchQuote.mockClear();
    expect(await start({ mode: 'off' })).toBeNull();
    expect(fakeProvider.fetchQuote).not.toHaveBeenCalled();
  });

  it('does not ask about a product that tracks a chosen option', async () => {
    const outcome = await start({}, URL_OK, { variantId: 'L-512' });
    expect(outcome?.quote).toBeNull();
    expect(fakeProvider.fetchQuote).not.toHaveBeenCalled();
  });
});

describe('a refused key or a used-up quota pauses the source', () => {
  const HOUR = 60 * 60 * 1000;
  const fail = (status: number, headers = {}) =>
    fakeProvider.fetchQuote.mockRejectedValueOnce({ response: { status, headers, data: { error: { code: 'api_limit' } } } });
  const callsAt = async (at: number) => {
    fakeProvider.fetchQuote.mockClear();
    await start({}, URL_OK, undefined, () => at);
    return fakeProvider.fetchQuote.mock.calls.length;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    clearPriceSourceError('asin');
    getKey.mockResolvedValue('test-key');
    fakeProvider.fetchQuote.mockResolvedValue(quote());
  });

  it.each([401, 402, 429])('for an hour after HTTP %i', async (status) => {
    fail(status);
    await start();
    expect(await callsAt(NOW + HOUR - 1000)).toBe(0);
    expect(await callsAt(NOW + HOUR + 1000)).toBe(1);
  });

  it('for as long as Retry-After says, in seconds or as a date', async () => {
    fail(429, { 'retry-after': '120' });
    await start();
    expect(await callsAt(NOW + 119_000)).toBe(0);
    expect(await callsAt(NOW + 121_000)).toBe(1);

    fail(429, { 'retry-after': new Date(NOW + 3 * HOUR).toUTCString() });
    await start();
    expect(await callsAt(NOW + 2 * HOUR)).toBe(0);
    expect(await callsAt(NOW + 3 * HOUR + 1000)).toBe(1);
  });

  it('but not after an ordinary failure', async () => {
    fail(500);
    await start();
    expect(await callsAt(NOW + 1000)).toBe(1);
  });
});

describe('applyPriceSourceQuote adds evidence, not a verdict', () => {
  const outcomeOf = (q: PriceSourceQuote | null) => ({ provider: fakeProvider as unknown as PriceSourceProvider, quote: q, steps: [] });
  const pagePrice = (currency = 'USD') => ({ price: 26.49, currency, method: 'custom-css', selector: '.a-offscreen', confidence: 0.9 });

  it('adds one candidate, without a selector to learn, and does not set the price itself', () => {
    const result = emptyResult();
    result.priceCandidates = [pagePrice()];
    applyPriceSourceQuote(outcomeOf(quote()), result, [], true);

    expect(result.priceCandidates).toHaveLength(2);
    expect(result.priceCandidates[1]).toMatchObject({ price: 25.99, currency: 'USD', method: PRICE_SOURCE_METHOD });
    expect(result.priceCandidates[1].selector).toBeUndefined();
    expect(result.price).toBeNull();
  });

  it('is left out when the page is in another currency or its option is undecided', () => {
    const euro = emptyResult();
    euro.priceCandidates = [pagePrice('EUR')];
    applyPriceSourceQuote(outcomeOf(quote()), euro, [], true);
    expect(euro.priceCandidates).toHaveLength(1);

    const open = emptyResult();
    open.variantChoice = { by: 'open', options: [] };
    applyPriceSourceQuote(outcomeOf(quote()), open, [], true);
    expect(open.priceCandidates).toHaveLength(0);
  });

  it('uses its stock status and name only when the page was not read', () => {
    const facts = quote({ stockStatus: 'in_stock', name: 'From the API' });
    const read = emptyResult();
    applyPriceSourceQuote(outcomeOf(facts), read, [], true);
    expect(read).toMatchObject({ stockStatus: 'unknown', name: null });

    const unread = emptyResult();
    applyPriceSourceQuote(outcomeOf(facts), unread, [], false);
    expect(unread).toMatchObject({ stockStatus: 'in_stock', name: 'From the API' });
  });
});
