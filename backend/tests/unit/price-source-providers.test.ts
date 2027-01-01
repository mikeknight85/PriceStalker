import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { asinProvider, parseAmazonUrl } from '../../src/services/scraper/sources/providers/asin';
import { getPriceSourceProvider, listPriceSourceProviders, PRICE_SOURCE_KEY_SETTING_PATTERN, priceSourceKeySetting } from '../../src/services/scraper/sources';

/**
 * The price source of issue #352, against faked HTTP. No call leaves the
 * process: axios is mocked and every answer below is shaped after the public
 * OpenAPI document of asin.dev.
 */

vi.mock('axios');

const request = { apiKey: 'test-key', storedOnly: false };

describe('price source registry', () => {
  it('registers Asin and nothing it does not know', () => {
    expect(listPriceSourceProviders().map(p => p.id).sort()).toEqual(['asin']);
    expect(getPriceSourceProvider('asin')).toBe(asinProvider);
    expect(getPriceSourceProvider('nope')).toBeNull();
    expect(getPriceSourceProvider(null)).toBeNull();
    // Not a prototype property dressed up as a provider.
    expect(getPriceSourceProvider('toString')).toBeNull();
  });

  it('names every key setting so the redaction pattern matches it', () => {
    for (const p of listPriceSourceProviders()) {
      expect(PRICE_SOURCE_KEY_SETTING_PATTERN.test(priceSourceKeySetting(p.id))).toBe(true);
    }
    expect(PRICE_SOURCE_KEY_SETTING_PATTERN.test('anthropic_api_key')).toBe(false);
  });
});

describe('Asin provider', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads the ASIN and marketplace from the usual Amazon link forms', () => {
    expect(parseAmazonUrl('https://www.amazon.com/dp/B0B92YY65J')).toEqual({ asin: 'B0B92YY65J', marketplace: 'com' });
    expect(parseAmazonUrl('https://www.amazon.co.uk/Some-Title/dp/b0b92yy65j/ref=sr_1_1?th=1')).toEqual({ asin: 'B0B92YY65J', marketplace: 'co.uk' });
    expect(parseAmazonUrl('https://amazon.de/gp/product/B0CQTJ59FR')).toEqual({ asin: 'B0CQTJ59FR', marketplace: 'de' });
    expect(parseAmazonUrl('https://www.amazon.co.jp/gp/aw/d/B0CQTJ59FR')).toEqual({ asin: 'B0CQTJ59FR', marketplace: 'co.jp' });
  });

  it('does not claim stores or pages it cannot read', () => {
    expect(parseAmazonUrl('https://www.amazon.com.au/dp/B0B92YY65J')).toBeNull(); // not an Asin marketplace
    expect(parseAmazonUrl('https://www.amazon.com/s?k=airpods')).toBeNull();
    expect(parseAmazonUrl('https://www.notamazon.com/dp/B0B92YY65J')).toBeNull();
    expect(parseAmazonUrl('not a url')).toBeNull();
    expect(asinProvider.supportsUrl('https://www.walmart.com/ip/123456789')).toBe(false);
  });

  it('posts the ASIN with a Bearer key and uses Amazon\'s own offer', async () => {
    vi.mocked(axios.post).mockResolvedValue({
      status: 200,
      data: {
        asin: 'B09DFCB66S', marketplace: 'com', currency: 'USD', fetched_at: '2026-11-03T08:00:12.441Z', charged: false,
        amazon_price: 79.99, lowest_new_price: 74.5, lowest_used_price: 61.2,
        offers: [
          { seller: 'Amazon Resale', price: 61.2, amazon: false, used: true },
          { seller: 'Example Audio Store', price: 74.5, amazon: false, used: false },
          { seller: 'Amazon', price: 79.99, amazon: true, used: false },
        ],
      },
    });

    const quote = await asinProvider.fetchQuote({ url: 'https://www.amazon.com/dp/B09DFCB66S', ...request });

    expect(axios.post).toHaveBeenCalledWith(
      'https://www.asin.dev/api/v1/offers',
      { asin: 'B09DFCB66S', marketplace: 'com' },
      { headers: { Authorization: 'Bearer test-key' }, timeout: 20_000, signal: expect.any(AbortSignal), maxRedirects: 0, maxContentLength: 1024 * 1024 }
    );
    // Not the cheaper marketplace or used offer.
    expect(quote).toMatchObject({ price: 79.99, currency: 'USD', stockStatus: 'in_stock', observedAt: '2026-11-03T08:00:12.441Z' });
    expect(quote?.detail).toContain("Amazon's own offer");
  });

  it('gives no price, and no stock status, when Amazon does not sell it', async () => {
    vi.mocked(axios.post).mockResolvedValue({
      status: 200,
      data: {
        asin: 'B0B92YY65J', marketplace: 'de', currency: 'eur', fetched_at: '2026-12-10T08:00:00Z', charged: true,
        amazon_price: null, lowest_new_price: 25.99, lowest_used_price: 12.5,
        // Used offers are only recognised from Amazon's own outlet, so this one
        // could be used although it is listed as new.
        offers: [{ seller: 'Xmenha', price: 25.99, amazon: false, used: false }],
      },
    });

    const quote = await asinProvider.fetchQuote({ url: 'https://www.amazon.de/dp/B0B92YY65J', ...request });
    expect(quote).toMatchObject({ price: null, currency: 'EUR', stockStatus: 'unknown' });
  });

  it('ignores an answer about another ASIN', async () => {
    vi.mocked(axios.post).mockResolvedValue({
      status: 200, data: { asin: 'B000000000', currency: 'USD', fetched_at: '2026-12-10T08:00:00Z', amazon_price: 5 },
    });
    expect(await asinProvider.fetchQuote({ url: 'https://www.amazon.com/dp/B0B92YY65J', ...request })).toBeNull();
  });

  it('only reads the last known offers when asked to spend nothing', async () => {
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { currency: 'USD', fetched_at: null, amazon_price: null, offers: [] } });
    await asinProvider.fetchQuote({ url: 'https://www.amazon.com/dp/B0B92YY65J', ...request, storedOnly: true });
    expect(axios.get).toHaveBeenCalledWith(
      'https://www.asin.dev/api/v1/offers',
      expect.objectContaining({ params: { asin: 'B0B92YY65J', marketplace: 'com' }, maxRedirects: 0 })
    );
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('lets API errors through for the caller to trace', async () => {
    vi.mocked(axios.post).mockRejectedValue(Object.assign(new Error('Request failed with status code 402'), {
      response: { status: 402, data: { error: { code: 'insufficient_credits', message: 'No credits left' } } },
    }));
    await expect(asinProvider.fetchQuote({ url: 'https://www.amazon.com/dp/B0B92YY65J', ...request })).rejects.toThrow('402');
  });
});
