import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { asinProvider, parseAmazonUrl } from '../../src/services/scraper/sources/providers/asin';
import { waltrackProvider, parseWalmartUrl } from '../../src/services/scraper/sources/providers/waltrack';
import { getPriceSourceProvider, listPriceSourceProviders, PRICE_SOURCE_KEY_SETTING_PATTERN, priceSourceKeySetting } from '../../src/services/scraper/sources';

/**
 * The two price sources of issue #352, against faked HTTP. No call leaves the
 * process: axios is mocked and every answer below is shaped after the public
 * OpenAPI documents of asin.dev and waltrack.dev.
 */

vi.mock('axios');

const request = { apiKey: 'test-key', timeoutMs: 1000 };

describe('price source registry', () => {
  it('registers Asin and Waltrack and nothing it does not know', () => {
    expect(listPriceSourceProviders().map(p => p.id).sort()).toEqual(['asin', 'waltrack']);
    expect(getPriceSourceProvider('asin')).toBe(asinProvider);
    expect(getPriceSourceProvider('waltrack')).toBe(waltrackProvider);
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

  it('posts the ASIN with a Bearer key and prefers Amazon\'s own offer', async () => {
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
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-key' }), timeout: 1000 })
    );
    // Amazon sells it, so the figure is Amazon's: what the default Amazon price
    // selectors read on the page, not the cheaper marketplace or used offer.
    expect(quote).toMatchObject({ price: 79.99, currency: 'USD', stockStatus: 'in_stock', observedAt: '2026-11-03T08:00:12.441Z' });
    expect(quote?.detail).toContain("Amazon's own offer");
  });

  it('falls back to the cheapest new offer when Amazon does not sell it', async () => {
    vi.mocked(axios.post).mockResolvedValue({
      status: 200,
      data: {
        asin: 'B0B92YY65J', marketplace: 'com', currency: 'USD', fetched_at: '2026-12-10T08:00:00Z', charged: true,
        amazon_price: null, lowest_new_price: 25.99, lowest_used_price: null,
        offers: [{ seller: 'Xmenha', price: 25.99, amazon: false, used: false }],
      },
    });

    const quote = await asinProvider.fetchQuote({ url: 'https://www.amazon.com/dp/B0B92YY65J', ...request });
    expect(quote).toMatchObject({ price: 25.99, currency: 'USD', stockStatus: 'in_stock' });
    expect(quote?.detail).toContain('from Xmenha');
  });

  it('never offers a used price and leaves stock to the page when nothing new is sold', async () => {
    vi.mocked(axios.post).mockResolvedValue({
      status: 200,
      data: {
        asin: 'B0B92YY65J', marketplace: 'de', currency: 'eur', fetched_at: '2026-12-10T08:00:00Z', charged: true,
        amazon_price: null, lowest_new_price: null, lowest_used_price: 12.5,
        offers: [{ seller: 'Amazon Resale', price: 12.5, amazon: false, used: true }],
      },
    });

    const quote = await asinProvider.fetchQuote({ url: 'https://www.amazon.de/dp/B0B92YY65J', ...request });
    expect(quote).toMatchObject({ price: null, currency: 'EUR', stockStatus: 'unknown' });
  });

  it('lets API errors through for the caller to trace', async () => {
    vi.mocked(axios.post).mockRejectedValue(Object.assign(new Error('Request failed with status code 402'), {
      response: { status: 402, data: { error: { code: 'insufficient_credits', message: 'No credits left' } } },
    }));
    await expect(asinProvider.fetchQuote({ url: 'https://www.amazon.com/dp/B0B92YY65J', ...request })).rejects.toThrow('402');
  });
});

describe('Waltrack provider', () => {
  beforeEach(() => vi.clearAllMocks());

  const product = {
    product_id: '8f0b3c7e-2a4d-4e51-9c1a-6d2f1b9e7a30',
    item_id: '17835006350',
    title: 'Apple AirPods Pro 3',
    image: 'https://i5.walmartimages.com/seo/AirPods-Pro-3.jpeg',
    currency: 'USD',
    price: 149,
    in_stock: true,
    seller: 'Walmart.com',
    alert_on_drop: true,
    checking: false,
    last_error: null,
    last_checked_at: '2026-12-10T08:00:12.441Z',
  };

  it('reads the item ID from walmart.com links only', () => {
    expect(parseWalmartUrl('https://www.walmart.com/ip/Apple-AirPods-Pro-3/17835006350')).toEqual({ itemId: '17835006350' });
    expect(parseWalmartUrl('https://www.walmart.com/ip/17835006350?athbdg=L1600')).toEqual({ itemId: '17835006350' });
    expect(parseWalmartUrl('https://www.walmart.ca/ip/17835006350')).toBeNull();
    expect(parseWalmartUrl('https://www.walmart.com/search?q=airpods')).toBeNull();
  });

  it('returns the latest check of an item already on the watchlist and changes nothing on it', async () => {
    vi.mocked(axios.post).mockResolvedValue({ status: 200, data: product });

    const quote = await waltrackProvider.fetchQuote({ url: 'https://www.walmart.com/ip/Apple-AirPods-Pro-3/17835006350', ...request });

    expect(axios.post).toHaveBeenCalledWith(
      'https://www.waltrack.dev/api/v1/products',
      { product: '17835006350', marketplace: 'com', wait: true },
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-key' }) })
    );
    // 200 means the key's owner already tracks it: their alert stays as set.
    expect(axios.patch).not.toHaveBeenCalled();
    expect(quote).toMatchObject({
      price: 149,
      currency: 'USD',
      name: 'Apple AirPods Pro 3',
      imageUrl: product.image,
      stockStatus: 'in_stock',
      observedAt: product.last_checked_at,
    });
  });

  it('turns the drop alert off on a watchlist entry it created', async () => {
    vi.mocked(axios.post).mockResolvedValue({ status: 201, data: product });
    vi.mocked(axios.patch).mockResolvedValue({ status: 200, data: { ...product, alert_on_drop: false } });

    const quote = await waltrackProvider.fetchQuote({ url: 'https://www.walmart.com/ip/17835006350', ...request });

    expect(axios.patch).toHaveBeenCalledWith(
      `https://www.waltrack.dev/api/v1/products/${product.product_id}`,
      { alert_on_drop: false },
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer test-key' }) })
    );
    expect(quote?.price).toBe(149);
    expect(quote?.detail).toContain('drop alert off');
  });

  it('still answers when turning the alert off fails', async () => {
    vi.mocked(axios.post).mockResolvedValue({ status: 201, data: product });
    vi.mocked(axios.patch).mockRejectedValue(new Error('timeout'));

    const quote = await waltrackProvider.fetchQuote({ url: 'https://www.walmart.com/ip/17835006350', ...request });
    expect(quote?.price).toBe(149);
    expect(quote?.detail).toContain('failed');
  });

  it('offers no figure while the first check is still running', async () => {
    vi.mocked(axios.post).mockResolvedValue({ status: 201, data: { ...product, alert_on_drop: false, checking: true, price: null, in_stock: null } });

    const quote = await waltrackProvider.fetchQuote({ url: 'https://www.walmart.com/ip/17835006350', ...request });
    expect(quote).toMatchObject({ price: null, stockStatus: 'unknown' });
  });

  it('reports out of stock without inventing a price', async () => {
    vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { ...product, price: null, in_stock: false } });

    const quote = await waltrackProvider.fetchQuote({ url: 'https://www.walmart.com/ip/17835006350', ...request });
    expect(quote).toMatchObject({ price: null, stockStatus: 'out_of_stock' });
  });
});
