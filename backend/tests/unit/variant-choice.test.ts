import { describe, it, expect } from 'vitest';
import * as cheerio from 'cheerio';
import type { RetailerConfig } from '../../src/models/types';
import type { PriceCandidate, ScrapedProductWithVoting } from '../../src/types/scraper';
import type { VariantTarget } from '../../src/types/variants';
import { extractJsonLdCandidates } from '../../src/services/scraper/extractors/price-extraction';
import { extractVariants } from '../../src/services/scraper/extractors/variants';
import { applyChosenVariant, chooseVariant, holdPriceOfOpenChoice } from '../../src/services/scraper/arbitrators/variant-choice';

/**
 * Which variant a scrape is about (issue #277), in one order: the user's pick,
 * then the one the URL names (#367), then nobody knows.
 */

const PAGE = 'https://shop.test/laptop';

interface Offer { sku?: string; size?: string; price?: number; stock?: string; currency?: string; url?: string; name?: string }

const jsonLd = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

const group = (...offers: Offer[]) => jsonLd({
  '@type': 'ProductGroup',
  name: 'Laptop',
  hasVariant: offers.map(o => ({
    '@type': 'Product',
    name: o.name ?? `Laptop ${o.size}`,
    sku: o.sku,
    size: o.size,
    url: o.url,
    offers: {
      '@type': 'Offer',
      price: o.price,
      priceCurrency: o.currency ?? 'USD',
      availability: o.stock && `https://schema.org/${o.stock}`,
    },
  })),
});

const range = jsonLd({
  '@type': 'Product',
  name: 'Laptop',
  offers: { '@type': 'AggregateOffer', lowPrice: 1049, highPrice: 1249, priceCurrency: 'USD' },
});

const small: Offer = { sku: 'L-256', size: '256 GB', price: 1000, stock: 'InStock' };
const large: Offer = { sku: 'L-512', size: '512 GB', price: 1300, stock: 'InStock' };

interface Check {
  target?: VariantTarget;
  url?: string;
  /** The price recorded last time. */
  anchor?: number;
  config?: Partial<RetailerConfig>;
  /** What the page's ordinary extraction said. */
  page?: Partial<ScrapedProductWithVoting>;
  candidates?: PriceCandidate[];
}

/** One scrape of `html`, from extraction to the decision. */
function check(html: string, { target, url = PAGE, anchor, config, page, candidates }: Check = {}) {
  const $ = cheerio.load(html);
  const priceCandidates = candidates ?? extractJsonLdCandidates($, undefined, undefined, 'USD', undefined, url);
  const found = extractVariants($, html, config, { currencyHint: 'USD', pageUrl: url });
  const choice = chooseVariant({ ...found, target, url, candidates: priceCandidates, currencyHint: 'USD' });
  const cheapest = [...priceCandidates].sort((a, b) => a.price - b.price)[0];
  const result = {
    name: 'Laptop', url, imageUrl: null, aiStatus: null, needsReview: false, stockStatus: 'in_stock',
    priceCandidates,
    selectedMethod: 'json-ld',
    price: cheapest ? { price: cheapest.price, currency: cheapest.currency } : null,
    ...page,
  } as ScrapedProductWithVoting;
  const pagePriceNeeded = choice.by === 'user' ? applyChosenVariant(choice, result, []) : false;
  if (choice.by === 'open') holdPriceOfOpenChoice(choice, result, anchor, []);
  return { choice, result, pagePriceNeeded };
}

const picked = (o: Offer): VariantTarget => ({ variantId: o.sku, variantOptions: o.size ? [o.size] : null, variantLabel: o.size });

describe('which variant is tracked', () => {
  it("puts the user's pick before the variant the URL names", () => {
    const html = group({ ...small, url: `${PAGE}?sku=L-256` }, { ...large, url: `${PAGE}?sku=L-512` });
    const url = `${PAGE}?sku=L-256`;

    const { choice, result } = check(html, { url, target: picked(large) });
    expect(choice.by).toBe('user');
    expect(result.price).toEqual({ price: 1300, currency: 'USD' });
  });

  it('uses the variant the URL names when the user picked none', () => {
    const html = group({ ...small, url: `${PAGE}?sku=L-256` }, { ...large, url: `${PAGE}?sku=L-512` });
    const { choice } = check(html, { url: `${PAGE}?sku=L-512` });
    expect(choice).toMatchObject({ by: 'url', resolution: { matchedVariants: [{ id: 'L-512' }] } });
  });

  it('is open with neither, and there is nothing to choose when all options cost the same', () => {
    expect(check(group(small, large)).choice).toMatchObject({ by: 'open', options: [{ id: 'L-256' }, { id: 'L-512' }] });
    expect(check(group(small, { ...large, price: 1000 })).choice.by).toBe('none');
  });

  it('does not take several sellers of one product for variants', () => {
    const html = jsonLd({
      '@type': 'Product',
      name: 'Laptop',
      offers: [
        { '@type': 'Offer', price: 900, seller: { name: 'Shop A' } },
        { '@type': 'Offer', price: 1200, seller: { name: 'Shop B' } },
      ],
    });
    expect(extractVariants(cheerio.load(html), html).variants).toEqual([]);
  });
});

describe('a variant the user picked is never swapped for another', () => {
  it('follows it through reordering, renaming and a price change', () => {
    expect(check(group(large, small), { target: picked(small) }).result.price?.price).toBe(1000);
    expect(check(group({ ...small, size: '256GB SSD' }, large), { target: picked(small) }).result.price?.price).toBe(1000);
    // Now costs what the other one used to cost.
    expect(check(group({ ...small, price: 1300 }, { ...large, price: 1000 }), { target: picked(small), anchor: 1000 }).result.price?.price).toBe(1300);
  });

  it('follows it to a new ID only when the options are exactly the same', () => {
    expect(check(group({ ...small, sku: 'NEW' }, large), { target: picked(small) }).result.price?.price).toBe(1000);

    const target: VariantTarget = { variantId: 'GONE', variantOptions: ['Small'] };
    const { result } = check(group({ sku: 'A', size: 'Small / Red', price: 20 }, { sku: 'B', size: 'Small / Blue', price: 30 }), { target });
    expect(result).toMatchObject({ price: null, unavailableReason: 'variant_not_found' });
  });

  it('keeps the last price and stock, and asks, when it is gone', () => {
    const { result } = check(group(large, { sku: 'L-1T', size: '1 TB', price: 1600, stock: 'InStock' }), { target: picked(small), anchor: 1000 });
    expect(result).toMatchObject({
      price: null,
      // Not "sold out": a renamed option looks the same, and a later
      // "back in stock" would be about something that never happened.
      stockStatus: 'unknown',
      needsReview: true,
      reviewReason: 'multiple_options',
      unavailableReason: 'variant_not_found',
    });
  });

  it('does not use the page price when the variants cannot be read', () => {
    const { result, pagePriceNeeded } = check('<p>$1,300</p>', {
      target: picked(small),
      candidates: [{ price: 1300, currency: 'USD', method: 'generic-css', confidence: 0.6 }],
    });
    expect(pagePriceNeeded).toBe(false);
    expect(result).toMatchObject({ price: null, priceCandidates: [], unavailableReason: 'variant_extraction_failed' });
  });

  it('reports the stock of the variant, not of the page', () => {
    const html = group({ ...small, stock: 'OutOfStock' }, large);
    expect(check(html, { target: picked(small), page: { stockStatus: 'in_stock' } }).result).toMatchObject({ stockStatus: 'out_of_stock', price: null });
    expect(check(html, { target: picked(large), page: { stockStatus: 'out_of_stock' } }).result).toMatchObject({ stockStatus: 'in_stock', price: { price: 1300 } });
  });

  it('says that stock is unknown, and why, instead of calling it sold out', () => {
    const page = { stockStatus: 'in_stock' as const };
    expect(check(group({ ...small, stock: 'AvailableSoonish' }, large), { target: picked(small), page }).result)
      .toMatchObject({ stockStatus: 'unknown', stockUnknownReason: 'stock_unrecognised', price: { price: 1000 } });
    expect(check(group({ ...small, stock: undefined }, large), { target: picked(small), page }).result)
      .toMatchObject({ stockStatus: 'unknown', stockUnknownReason: 'stock_not_found' });
  });

  it('reports a new currency as such', () => {
    const { result } = check(group({ ...small, currency: 'EUR' }, large), { target: picked(small) });
    expect(result.price).toEqual({ price: 1000, currency: 'EUR' });
  });

  it('tells two options at the same price apart', () => {
    const html = group({ sku: 'RED', size: 'Red', price: 50, stock: 'InStock' }, { sku: 'BLUE', size: 'Blue', price: 50, stock: 'OutOfStock' });
    expect(check(html, { target: { variantId: 'RED' } }).result.stockStatus).toBe('in_stock');
    expect(check(html, { target: { variantId: 'BLUE' } }).result.stockStatus).toBe('out_of_stock');
  });

  it('ignores an ID that all variants share', () => {
    const html = group({ sku: 'PARENT', size: 'Red', price: 50 }, { sku: 'PARENT', size: 'Blue', price: 70 });
    const { choice } = check(html);
    expect(choice.by === 'open' && choice.options.map(o => o.id)).toEqual([undefined, undefined]);
    expect(check(html, { target: { variantOptions: ['Blue'] } }).result.price?.price).toBe(70);
  });

  it('keeps following the chosen end of a bare price range', () => {
    expect(check(range, { target: { variantId: 'range:high' } }).result).toMatchObject({ price: { price: 1249 }, stockStatus: 'in_stock' });
  });

  it('follows an option known only by its label', () => {
    const tiers = (a: number, b: number): PriceCandidate[] => [
      { price: a, currency: 'USD', method: 'custom-css', confidence: 0.9, context: '256GB Storage' },
      { price: b, currency: 'USD', method: 'custom-css', confidence: 0.9, context: '512GB Storage' },
    ];
    const { choice } = check('<p></p>', { candidates: tiers(1000, 1300) });
    const option = choice.by === 'open' ? choice.options.find(o => o.price === 1300) : undefined;
    expect(option?.label).toBe('512GB Storage');

    const target = { variantId: option!.id, variantLabel: option!.label };
    expect(check('<p></p>', { target, candidates: tiers(1300, 1100) }).result.price?.price).toBe(1100);
  });
});

describe('a check of a product nobody chose a variant for', () => {
  it('stays with the option still sold at the tracked price', () => {
    expect(check(group(small, large), { anchor: 1300 }).result.price?.price).toBe(1300);
    expect(check(group(small, large), { anchor: 1000 }).result.price?.price).toBe(1000);
  });

  it('keeps the last price and asks once no option costs that any more', () => {
    const { result } = check(group({ ...small, price: 800 }, large), { anchor: 1000 });
    expect(result).toMatchObject({ price: null, needsReview: true, unavailableReason: 'variant_choice_needed' });
  });

  it('keeps following the low end of a bare range, as it always has', () => {
    const { result } = check(range, { anchor: 1200 });
    expect(result).toMatchObject({ price: { price: 1049 }, needsReview: false });
    expect(result.unavailableReason).toBeUndefined();
  });

  it("leaves a price from the retailer's own rule alone", () => {
    const { result } = check(group(small, large), { anchor: 1100, page: { selectedMethod: 'custom-css', price: { price: 990, currency: 'USD' } } });
    expect(result.price?.price).toBe(990);
  });
});

describe('a large page', () => {
  it('reads 600 variants of a multi-megabyte page quickly', () => {
    const filler = 'x'.repeat(4000);
    const html = jsonLd({
      '@type': 'ProductGroup',
      name: 'Shirt',
      hasVariant: Array.from({ length: 600 }, (_, i) => ({
        '@type': 'Product', sku: `S-${i}`, size: `Size ${i}`, description: filler,
        offers: { '@type': 'Offer', price: 10 + i, priceCurrency: 'USD', availability: 'InStock' },
      })),
    });
    expect(html.length).toBeGreaterThan(2_000_000);
    const started = performance.now();
    expect(check(html, { target: { variantId: 'S-599' } }).result.price?.price).toBe(609);
    // Generous on purpose: this catches a quadratic mistake, not a slow machine.
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
