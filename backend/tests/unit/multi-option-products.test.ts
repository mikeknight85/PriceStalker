import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as cheerio from 'cheerio';
import { extractJsonLdCandidates } from '../../src/services/scraper/extractors/price-extraction';
import { evaluatePriceSelectors } from '../../src/services/scraper/extractors/price-utils';
import {
  hasMultiplePriceOptions,
  nameRangeOptions,
} from '../../src/services/scraper/arbitrators/multi-option';
import { runConsensusPhase } from '../../src/services/scraper/orchestration/consensus';
import { extractVariants } from '../../src/services/scraper/extractors/variants';
import { ProductDiscoveryService } from '../../src/services/domain/product/add/discovery';
import { ProductConfirmationService } from '../../src/services/domain/product/add/confirmation';
import { scrapeProductWithVoting } from '../../src/services/scraper';
import { productRepository } from '../../src/models';
import { productPersistenceService } from '../../src/services/domain/product/ProductPersistenceService';
import type { PriceCandidate, ScrapedProductWithVoting } from '../../src/types/scraper';

vi.mock('../../src/services/scraper', () => ({
  scrapeProductWithVoting: vi.fn(),
}));

vi.mock('../../src/utils/system/url-safety', () => ({
  assertUrlIsSafe: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../src/models', () => ({
  productRepository: {
    create: vi.fn(),
    findById: vi.fn(),
    update: vi.fn(),
    bulkSetCheckingPaused: vi.fn(),
  },
}));

vi.mock('../../src/services/domain/product/ProductPersistenceService', () => ({
  productPersistenceService: {
    saveScrapeResult: vi.fn(),
  },
}));

const withJsonLd = (obj: unknown) =>
  cheerio.load(`<script type="application/ld+json">${JSON.stringify(obj)}</script>`);

/** The options of a page as [id, label, price, currency]. */
const options = ($: cheerio.CheerioAPI) =>
  extractVariants($, $.html(), undefined, {}).variants.map(v => [v.id, v.label, v.price, v.currency] as const);

/** The labels the structured options get once the page's own labels are applied. */
const nameRange = (candidates: PriceCandidate[]) =>
  nameRangeOptions(
    candidates.filter(c => c.method === 'json-ld').map(c => ({
      label: c.context ?? '', options: [], price: c.price, stockStatus: 'unknown' as const, inStock: false,
    })),
    candidates
  ).map(o => o.label);

describe('Issue #277: Multi-option and variant product selection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('extractJsonLdCandidates', () => {
    it('offers both ends of an Apple Store AggregateOffer as options, but tracks only the low one', () => {
      const $ = withJsonLd({
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: 'MacBook Neo',
        offers: [
          {
            '@type': 'AggregateOffer',
            lowPrice: 1049.0,
            highPrice: 1249.0,
            priceCurrency: 'AUD',
          },
        ],
      });

      expect(extractJsonLdCandidates($)).toEqual([
        expect.objectContaining({ price: 1049, currency: 'AUD', method: 'json-ld' }),
      ]);
      expect(options($)).toEqual([
        ['range:low', 'Base / starting option', 1049, 'AUD'],
        ['range:high', 'Upgraded / top option', 1249, 'AUD'],
      ]);
    });

    it('emits a single candidate without synthetic option context when lowPrice equals highPrice or highPrice is absent', () => {
      const $equal = withJsonLd({
        '@type': 'Product',
        offers: {
          '@type': 'AggregateOffer',
          lowPrice: 299.0,
          highPrice: 299.0,
          priceCurrency: 'USD',
        },
      });
      expect(extractJsonLdCandidates($equal)).toEqual([
        { price: 299, currency: 'USD', method: 'json-ld', confidence: 0.95 },
      ]);

      const $lowOnly = withJsonLd({
        '@type': 'Product',
        offers: {
          '@type': 'AggregateOffer',
          lowPrice: 299.0,
          priceCurrency: 'USD',
        },
      });
      expect(extractJsonLdCandidates($lowOnly)).toEqual([
        { price: 299, currency: 'USD', method: 'json-ld', confidence: 0.95 },
      ]);
    });

    it('extracts all distinct nested offers inside AggregateOffer, preserving offer name/SKU and inheriting currency', () => {
      const $ = withJsonLd({
        '@type': 'Product',
        name: 'Surface Laptop',
        offers: {
          '@type': 'AggregateOffer',
          lowPrice: 2897,
          highPrice: 6299,
          priceCurrency: 'AUD',
          offers: [
            { '@type': 'Offer', name: '16GB / 256GB Platinum', price: 2897, sku: 'EP2-0001' },
            { '@type': 'Offer', name: '16GB / 512GB Platinum', price: 3299, sku: 'EP2-0002' },
            { '@type': 'Offer', price: 6299, sku: 'EP2-9999' },
            { '@type': 'Offer', name: '16GB / 512GB Black', price: 3299, sku: 'EP2-0003' },
          ],
        },
      });

      // Two colours at 3299 stay two options.
      expect(options($)).toEqual([
        ['EP2-0001', '16GB / 256GB Platinum', 2897, 'AUD'],
        ['EP2-0002', '16GB / 512GB Platinum', 3299, 'AUD'],
        ['EP2-9999', 'EP2-9999', 6299, 'AUD'],
        ['EP2-0003', '16GB / 512GB Black', 3299, 'AUD'],
      ]);
    });

    it('extracts ProductGroup hasVariant names as option contexts (Apple iPad Pro pattern)', () => {
      const $ = withJsonLd({
        '@context': 'https://schema.org',
        '@type': 'ProductGroup',
        name: 'iPad Pro',
        hasVariant: [
          {
            '@type': 'Product',
            name: '11-inch iPad\u00a0Pro Wi-Fi + Cellular 256GB with standard glass — Space Black',
            sku: 'ME2N4X/A',
            offers: {
              '@type': 'Offer',
              priceCurrency: 'AUD',
              price: 2349.0,
              sku: 'ME2N4X/A',
            },
          },
          {
            '@type': 'Product',
            name: '13-inch iPad Pro Wi-Fi 512GB with standard glass — Space Black',
            sku: 'MDYL4X/A',
            offers: {
              '@type': 'Offer',
              priceCurrency: 'AUD',
              price: 2949.0,
              sku: 'MDYL4X/A',
            },
          },
          {
            '@type': 'Product',
            name: 'iPad Pro',
            offers: {
              '@type': 'Offer',
              priceCurrency: 'AUD',
              price: 3999.0,
              sku: 'ME8D4X/A',
            },
          },
        ],
      });

      const found = options($);
      expect(found.map(([id]) => id)).toEqual(['ME2N4X/A', 'MDYL4X/A', 'ME8D4X/A']);
      expect(found.map(([, , price]) => price)).toEqual([2349, 2949, 3999]);
      expect(found[0][1]).toContain('Wi-Fi + Cellular 256GB with standard glass');
      // Named like its group: the SKU is all there is to tell it apart.
      expect(found[2][1]).toBe('ME8D4X/A');
    });

    it('synthesizes variant labels from color, size, and additionalProperty when hasVariant repeats base name', () => {
      const $ = withJsonLd({
        '@context': 'https://schema.org',
        '@type': 'ProductGroup',
        name: 'Running Shoe',
        hasVariant: [
          {
            '@type': 'Product',
            name: 'Running Shoe',
            color: 'Black',
            size: { '@type': 'SizeSpecification', name: '10' },
            offers: { '@type': 'Offer', priceCurrency: 'AUD', price: 180 },
          },
          {
            '@type': 'Product',
            name: 'Running Shoe',
            color: 'Space Black',
            additionalProperty: [{ '@type': 'PropertyValue', name: 'Storage', value: '512GB' }],
            offers: { '@type': 'Offer', priceCurrency: 'AUD', price: 220 },
          },
        ],
      });

      expect(options($).map(([, label, price]) => [price, label])).toEqual([
        [180, '10 / Black'],
        [220, 'Space Black / 512GB'],
      ]);
    });

    it('uses Offer.itemOffered.name as option context when Offer.name is absent', () => {
      const $ = withJsonLd({
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: 'Studio Display',
        offers: [
          {
            '@type': 'Offer',
            price: 2499,
            priceCurrency: 'AUD',
            itemOffered: { '@type': 'Product', name: 'Standard glass' },
          },
          {
            '@type': 'Offer',
            price: 2999,
            priceCurrency: 'AUD',
            itemOffered: { '@type': 'Product', name: 'Nano-texture glass' },
          },
        ],
      });

      expect(options($).map(([, label, price]) => [price, label])).toEqual([
        [2499, 'Standard glass'],
        [2999, 'Nano-texture glass'],
      ]);
    });

    it('maps StrikethroughPrice and ListPrice priceSpecification entries to original-price without triggering multi-option review', () => {
      const $ = withJsonLd({
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: 'Discounted Headphones',
        offers: {
          '@type': 'Offer',
          priceCurrency: 'USD',
          priceSpecification: [
            { '@type': 'UnitPriceSpecification', price: 199, priceCurrency: 'USD' },
            {
              '@type': 'UnitPriceSpecification',
              price: 299,
              priceCurrency: 'USD',
              priceType: 'https://schema.org/StrikethroughPrice',
            },
            {
              '@type': 'UnitPriceSpecification',
              price: 319,
              priceCurrency: 'USD',
              priceType: 'https://schema.org/ListPrice',
            },
          ],
        },
      });

      const candidates = extractJsonLdCandidates($);
      expect(candidates.find(c => c.price === 199)?.method).toBe('json-ld');
      expect(candidates.find(c => c.price === 299)?.method).toBe('original-price');
      expect(candidates.find(c => c.price === 319)?.method).toBe('original-price');
      expect(hasMultiplePriceOptions(candidates)).toBe(false);
    });

    it('preserves ProductGroup hasVariant names on Offer.priceSpecification and ignores nested brand names', () => {
      const $ = withJsonLd({
        '@context': 'https://schema.org',
        '@type': 'ProductGroup',
        name: 'Mac Studio',
        hasVariant: [
          {
            '@type': 'Product',
            name: 'M4 Max / 36GB / 512GB',
            brand: { '@type': 'Brand', name: 'Apple' },
            offers: {
              '@type': 'Offer',
              priceCurrency: 'AUD',
              priceSpecification: [{ '@type': 'UnitPriceSpecification', price: 3499, priceCurrency: 'AUD' }],
            },
          },
          {
            '@type': 'Product',
            name: 'M3 Ultra / 96GB / 1TB',
            brand: { '@type': 'Brand', name: 'Apple' },
            offers: {
              '@type': 'Offer',
              priceCurrency: 'AUD',
              priceSpecification: [{ '@type': 'UnitPriceSpecification', price: 6999, priceCurrency: 'AUD' }],
            },
          },
        ],
      });

      expect(options($).map(([, label, price]) => [price, label])).toEqual([
        [3499, 'M4 Max / 36GB / 512GB'],
        [6999, 'M3 Ultra / 96GB / 1TB'],
      ]);
    });
  });

  describe('evaluatePriceSelectors DOM context', () => {
    it('captures nearby container labels when a CSS selector matches multiple distinct prices', () => {
      const html = `
        <div class="tier-list">
          <div class="tier-card">
            <h3>256GB Storage</h3>
            <span class="tier-price">$1,049.00</span>
          </div>
          <div class="tier-card">
            <h3>512GB Storage</h3>
            <span class="tier-price">$1,249.00</span>
          </div>
        </div>
      `;
      const $ = cheerio.load(html);
      const candidates = evaluatePriceSelectors($, ['.tier-price'], 'custom-css', 0.9, 'AUD', 'en-AU', 40, false, html);

      expect(candidates).toHaveLength(2);
      expect(candidates[0].price).toBe(1049);
      expect(candidates[0].context).toBe('256GB Storage');
      expect(candidates[1].price).toBe(1249);
      expect(candidates[1].context).toBe('512GB Storage');
    });

    it('preserves raw substring context when a selector matches only a single price', () => {
      const html = `<div class="buybox"><h3>MacBook Neo</h3><span class="price">$1,049.00</span></div>`;
      const $ = cheerio.load(html);
      const candidates = evaluatePriceSelectors($, ['.price'], 'custom-css', 0.9, 'AUD', 'en-AU', 40, false, html);

      expect(candidates).toHaveLength(1);
      expect(candidates[0].context).toBe('$1,049.00');
    });

    it('gracefully skips DOM context walking when a selector matches more than 60 elements', () => {
      let cards = '';
      for (let i = 1; i <= 65; i++) {
        cards += `<div class="card"><h3>Option ${i}</h3><span class="price">$${100 + i}.00</span></div>`;
      }
      const html = `<div class="grid">${cards}</div>`;
      const $ = cheerio.load(html);
      const candidates = evaluatePriceSelectors($, ['.price'], 'custom-css', 0.9, 'USD', 'en-US', 40, false, html);

      expect(candidates).toHaveLength(40);
      expect(candidates[0].price).toBe(101);
      expect(candidates[0].context).toBe('$101.00');
    });
  });

  describe('hasMultiplePriceOptions & ProductDiscoveryService', () => {
    it('still sees the options of a page when a price API answered as well (issue #352)', () => {
      const option = (price: number): PriceCandidate => ({ price, currency: 'USD', method: 'generic-css', selector: '.price', confidence: 0.5 });
      const api: PriceCandidate = { price: 25, currency: 'USD', method: 'price-source', confidence: 0.9 };
      expect(hasMultiplePriceOptions([option(20), option(30), api])).toBe(true);
      expect(hasMultiplePriceOptions([option(20), api])).toBe(false);
    });

    const discoveryService = new ProductDiscoveryService();

    it('triggers reviewReason=multiple_options for Apple Store AggregateOffer even if consensus did not flag review', async () => {
      vi.mocked(scrapeProductWithVoting).mockResolvedValueOnce({
        name: 'MacBook Neo',
        price: { price: 1049, currency: 'AUD' },
        selectedMethod: 'json-ld',
        imageUrl: 'https://apple.com/macbook.jpg',
        url: 'https://www.apple.com/au/shop/buy-mac/macbook-neo',
        stockStatus: 'in_stock',
        needsReview: false,
        priceCandidates: [
          { price: 1049, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: 'Base / starting option' },
          { price: 1249, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: 'Upgraded / top option' },
          { price: 1049, currency: 'AUD', method: 'generic-css', confidence: 0.6, selector: '.price' },
        ],
      } as unknown as ScrapedProductWithVoting);

      const res = await discoveryService.initiateProductDiscovery(
        1,
        'https://www.apple.com/au/shop/buy-mac/macbook-neo',
        null
      );

      expect(res.needsReview).toBe(true);
      expect((res as any).reviewReason).toBe('multiple_options');
      expect(productRepository.create).not.toHaveBeenCalled();
    });

    it('upgrades no_consensus to multiple_options when multiple distinct tiers exist', async () => {
      vi.mocked(scrapeProductWithVoting).mockResolvedValueOnce({
        name: 'MacBook Neo',
        price: { price: 1049, currency: 'AUD' },
        selectedMethod: 'json-ld',
        imageUrl: null,
        url: 'https://www.apple.com/au/shop/buy-mac/macbook-neo',
        stockStatus: 'in_stock',
        needsReview: true,
        reviewReason: 'no_consensus',
        priceCandidates: [
          { price: 1049, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: 'Base / starting option' },
          { price: 1249, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: 'Upgraded / top option' },
        ],
      } as unknown as ScrapedProductWithVoting);

      const res = await discoveryService.initiateProductDiscovery(
        1,
        'https://www.apple.com/au/shop/buy-mac/macbook-neo',
        null
      );

      expect(res.needsReview).toBe(true);
      expect((res as any).reviewReason).toBe('multiple_options');
    });

    it('does NOT trigger multiple_options for single-price products, #308 overrides, member/original prices, or <=5% differences', () => {
      // Single json-ld + noisy generic-css
      expect(
        hasMultiplePriceOptions([
          { price: 100, currency: 'USD', method: 'json-ld', confidence: 0.95 },
          { price: 25, currency: 'USD', method: 'generic-css', confidence: 0.6, selector: '.addon' },
        ])
      ).toBe(false);

      // #308: single custom-css vs single stale json-ld
      expect(
        hasMultiplePriceOptions([
          { price: 100, currency: 'USD', method: 'custom-css', confidence: 0.9, selector: '.buybox' },
          { price: 129.99, currency: 'USD', method: 'json-ld', confidence: 0.95 },
        ])
      ).toBe(false);

      // Standard + member + original
      expect(
        hasMultiplePriceOptions([
          { price: 100, currency: 'USD', method: 'json-ld', confidence: 0.95 },
          { price: 80, currency: 'USD', method: 'member-price', confidence: 0.95 },
          { price: 140, currency: 'USD', method: 'original-price', confidence: 0.95 },
        ])
      ).toBe(false);

      // <= 5% difference ($1000 vs $1010)
      expect(
        hasMultiplePriceOptions([
          { price: 1000, currency: 'USD', method: 'json-ld', confidence: 0.95 },
          { price: 1010, currency: 'USD', method: 'json-ld', confidence: 0.95 },
        ])
      ).toBe(false);
    });
  });

  describe('ProductConfirmationService.confirmNewProduct', () => {
    it('passes needsReview=false so anchor_price and preferred_extraction_method persist', async () => {
      const confirmationService = new ProductConfirmationService();
      vi.mocked(productRepository.create).mockResolvedValueOnce({ id: 77 } as any);
      vi.mocked(productRepository.findById).mockResolvedValueOnce({ id: 77, current_price: 1249 } as any);

      await confirmationService.confirmNewProduct(1, 'https://www.apple.com/au/shop/buy-mac/macbook-neo', {
        selectedPrice: 1249,
        selectedCurrency: 'AUD',
        selectedMethod: 'json-ld',
        name: 'MacBook Neo',
        stockStatus: 'in_stock',
      });

      expect(productPersistenceService.saveScrapeResult).toHaveBeenCalledWith(
        77,
        1,
        expect.objectContaining({
          needsReview: false,
          price: { price: 1249, currency: 'AUD' },
          selectedMethod: 'json-ld',
        }),
        'manual-add',
        undefined
      );
    });
  });

  describe('runConsensusPhase', () => {
    it('still tracks normal price drops on single-option products and respects #308 custom-css over stale json-ld', async () => {
      const singleDrop: ScrapedProductWithVoting = {
        name: 'Single Product',
        price: null,
        imageUrl: null,
        url: 'https://example.com/item',
        stockStatus: 'in_stock',
        aiStatus: null,
        needsReview: false,
        priceCandidates: [{ price: 80, currency: 'USD', method: 'json-ld', confidence: 0.95 }],
      };

      await runConsensusPhase(
        {
          url: singleDrop.url,
          html: '<html></html>',
          userId: 1,
          productId: 1,
          finalSkipAiExtraction: true,
          anchorPrice: 100,
          extractionSteps: [],
        },
        singleDrop
      );
      expect(singleDrop.price).toEqual({ price: 80, currency: 'USD' });

      const ruleVsJsonLd: ScrapedProductWithVoting = {
        name: 'Rule Product',
        price: null,
        imageUrl: null,
        url: 'https://example.com/item2',
        stockStatus: 'in_stock',
        aiStatus: null,
        needsReview: false,
        priceCandidates: [
          { price: 100, currency: 'USD', method: 'custom-css', confidence: 0.9, selector: '.buybox' },
          { price: 129.99, currency: 'USD', method: 'json-ld', confidence: 0.95 },
        ],
      };

      await runConsensusPhase(
        {
          url: ruleVsJsonLd.url,
          html: '<html></html>',
          userId: 1,
          productId: 2,
          finalSkipAiExtraction: true,
          anchorPrice: 129.99,
          extractionSteps: [],
        },
        ruleVsJsonLd
      );
      expect(ruleVsJsonLd.price).toEqual({ price: 100, currency: 'USD' });
      expect(ruleVsJsonLd.selectedMethod).toBe('custom-css');
    });
  });

  describe('nameRangeOptions', () => {
    it('upgrades generic AggregateOffer labels using descriptive DOM labels, preferring custom-css over generic-css', () => {
      const candidates: PriceCandidate[] = [
        { price: 1049, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: 'Base / starting option' },
        { price: 1249, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: 'Upgraded / top option' },
        { price: 1049, currency: 'AUD', method: 'generic-css', confidence: 0.6, context: 'Entry model' },
        { price: 1049, currency: 'AUD', method: 'custom-css', confidence: 0.9, context: '256GB Storage' },
        { price: 1249, currency: 'AUD', method: 'generic-css', confidence: 0.6, context: '512GB Storage' },
      ];

      const enriched = nameRange(candidates);
      expect(enriched[0]).toBe('256GB Storage');
      expect(enriched[1]).toBe('512GB Storage');
    });

    it('ignores raw price-only DOM substrings', () => {
      const candidates: PriceCandidate[] = [
        { price: 1049, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: 'Base / starting option' },
        { price: 1249, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: 'Upgraded / top option' },
        { price: 1049, currency: 'AUD', method: 'custom-css', confidence: 0.9, context: '$1,049.00' },
        { price: 1249, currency: 'AUD', method: 'custom-css', confidence: 0.9, context: 'A$1,249.00' },
        { price: 1049, currency: 'AUD', method: 'generic-css', confidence: 0.6, context: 'AUD 1,049' },
      ];

      const enriched = nameRange(candidates);
      expect(enriched[0]).toBe('Base / starting option');
      expect(enriched[1]).toBe('Upgraded / top option');
    });

    it('rejects price-boilerplate DOM text and accepts non-Latin Unicode variant labels', () => {
      const candidates: PriceCandidate[] = [
        { price: 1049, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: 'Base / starting option' },
        { price: 1249, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: 'Upgraded / top option' },
        { price: 1049, currency: 'AUD', method: 'custom-css', confidence: 0.9, context: 'From $1,049.00' },
        { price: 1049, currency: 'AUD', method: 'generic-css', confidence: 0.6, context: '$1,049 inc. GST' },
        { price: 1249, currency: 'AUD', method: 'custom-css', confidence: 0.9, context: '256GB 日本語' },
      ];

      const enriched = nameRange(candidates);
      expect(enriched[0]).toBe('Base / starting option');
      expect(enriched[1]).toBe('256GB 日本語');
    });

    it('does not overwrite existing specific JSON-LD offer names', () => {
      const candidates: PriceCandidate[] = [
        { price: 2897, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: '16GB / 256GB Platinum' },
        { price: 3299, currency: 'AUD', method: 'json-ld', confidence: 0.95, context: '16GB / 512GB Platinum' },
        { price: 3299, currency: 'AUD', method: 'custom-css', confidence: 0.9, context: 'Generic DOM Label' },
      ];

      const enriched = nameRange(candidates);
      expect(enriched[0]).toBe('16GB / 256GB Platinum');
      expect(enriched[1]).toBe('16GB / 512GB Platinum');
    });

  });
});
