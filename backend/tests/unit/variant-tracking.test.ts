import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as cheerio from 'cheerio';
import {
  extractSchemaVariants,
  extractJsonVariants,
  extractDomVariants,
  matchVariants,
  resolveVariantScrape,
  detectVariantConfigHeuristically,
} from '../../src/services/scraper/extractors/variants';
import {
  buildVariantKey,
  normalizeVariantToken,
} from '../../src/types/variants';

describe('Per-URL Variant Tracking', () => {
  describe('Schema.org extraction', () => {
    it('extracts variants from ProductGroup with hasVariant (size, color, material, pattern, variesBy, additionalProperty)', () => {
      const html = `
        <html><head>
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "ProductGroup",
          "name": "Trail Jacket",
          "variesBy": ["https://schema.org/size", "https://schema.org/color", "edition"],
          "hasVariant": [
            {
              "@type": "Product",
              "sku": "TJ-SM-BLK",
              "size": "Small",
              "color": "Black",
              "material": "Nylon",
              "pattern": "Solid",
              "edition": "Pro",
              "additionalProperty": [{ "@type": "PropertyValue", "name": "Fit", "value": "Slim" }],
              "offers": {
                "@type": "Offer",
                "price": "129.00",
                "priceCurrency": "USD",
                "availability": "https://schema.org/InStock"
              }
            },
            {
              "@type": "Product",
              "sku": "TJ-XS-BLK",
              "size": "X Small",
              "color": "Black",
              "offers": {
                "@type": "Offer",
                "price": "119.00",
                "priceCurrency": "USD",
                "availability": "https://schema.org/OutOfStock"
              }
            }
          ]
        }
        </script>
        </head><body></body></html>
      `;
      const $ = cheerio.load(html);
      const variants = extractSchemaVariants($, 'USD');
      expect(variants).toHaveLength(2);
      expect(variants[0]).toMatchObject({
        id: 'TJ-SM-BLK',
        stockStatus: 'in_stock',
        inStock: true,
        price: 129,
        currency: 'USD',
      });
      expect(variants[0].options).toEqual(
        expect.arrayContaining(['Small', 'Black', 'Nylon', 'Solid', 'Pro', 'Slim'])
      );
      expect(variants[1]).toMatchObject({
        id: 'TJ-XS-BLK',
        stockStatus: 'out_of_stock',
        inStock: false,
      });
    });

    it('reads Product with offers array and skips lone offer without variant itemOffered properties', () => {
      const loneOfferHtml = `
        <script type="application/ld+json">
        {
          "@type": "Product",
          "name": "Coffee Mug",
          "offers": {
            "@type": "Offer",
            "price": "18.00",
            "priceCurrency": "USD",
            "availability": "https://schema.org/InStock"
          }
        }
        </script>
      `;
      expect(extractSchemaVariants(cheerio.load(loneOfferHtml), 'USD')).toHaveLength(0);

      const loneVariantItemOfferedHtml = `
        <script type="application/ld+json">
        {
          "@type": "Product",
          "name": "Coffee Mug",
          "offers": {
            "@type": "Offer",
            "sku": "MUG-12OZ",
            "price": "18.00",
            "priceCurrency": "USD",
            "availability": "https://schema.org/InStock",
            "itemOffered": {
              "@type": "Product",
              "size": "12 oz",
              "color": "White"
            }
          }
        }
        </script>
      `;
      const singleVariant = extractSchemaVariants(cheerio.load(loneVariantItemOfferedHtml), 'USD');
      expect(singleVariant).toHaveLength(1);
      expect(singleVariant[0].options).toEqual(['12 oz', 'White']);

      const multiOfferHtml = `
        <script type="application/ld+json">
        {
          "@type": "Product",
          "name": "Running Shoe",
          "offers": [
            {
              "@type": "Offer",
              "name": "US 9",
              "sku": "SHOE-9",
              "price": "99.50",
              "priceCurrency": "USD",
              "availability": "https://schema.org/InStock"
            },
            {
              "@type": "Offer",
              "sku": "SHOE-10",
              "price": "99.50",
              "priceCurrency": "USD",
              "availability": "https://schema.org/OutOfStock",
              "itemOffered": { "@type": "Product", "name": "US 10" }
            }
          ]
        }
        </script>
      `;
      const multi = extractSchemaVariants(cheerio.load(multiOfferHtml), 'USD');
      expect(multi).toHaveLength(2);
      expect(multi[0]).toMatchObject({ id: 'SHOE-9', label: 'US 9', stockStatus: 'in_stock', price: 99.5 });
      expect(multi[1]).toMatchObject({ id: 'SHOE-10', label: 'US 10', stockStatus: 'out_of_stock' });
    });
  });

  describe('Embedded / Returned JSON extraction', () => {
    it('supports WooCommerce attribute-embedded JSON, wildcards, availability, price divisor, and ID', () => {
      const variations = [
        {
          variation_id: 401,
          attributes: { attribute_pa_size: 'X-Large', attribute_pa_color: 'Navy' },
          is_in_stock: true,
          display_price: 4999,
        },
        {
          variation_id: 402,
          attributes: { attribute_pa_size: 'Small', attribute_pa_color: 'Navy' },
          is_in_stock: false,
          display_price: 4500,
        },
      ];
      const escaped = JSON.stringify(variations).replace(/"/g, '&quot;');
      const html = `<form class="variations_form" data-product_variations="${escaped}"></form>`;

      const variants = extractJsonVariants(
        html,
        {
          sourceType: 'css',
          source: 'form.variations_form|data-product_variations',
          variantsPath: '',
          optionPaths: ['attributes.*'],
          availabilityPath: 'is_in_stock',
          pricePath: 'display_price',
          priceDivisor: 100,
          idPath: 'variation_id',
        },
        undefined,
        undefined,
        'USD'
      );

      expect(variants).toHaveLength(2);
      expect(variants[0]).toMatchObject({
        id: '401',
        options: ['X-Large', 'Navy'],
        stockStatus: 'in_stock',
        price: 49.99,
        currency: 'USD',
      });
      expect(variants[1]).toMatchObject({
        id: '402',
        stockStatus: 'out_of_stock',
        price: 45,
      });
    });

    it('supports regex capture group, nested * wildcards, stock counts, and phrase rules', () => {
      const html = `
        <script>
          window.__STATE__ = {"props":{"variants":[
            {"sku":"V1","options":[{"value":[{"label":"Medium"}]}],"qty":0},
            {"sku":"V2","options":[{"value":[{"label":"Large"}]}],"qty":4}
          ]}};
        </script>
      `;

      const variants = extractJsonVariants(
        html,
        {
          sourceType: 'regex',
          source: 'window\\.__STATE__\\s*=\\s*(\\{.*?\\});',
          variantsPath: 'props.variants',
          optionPaths: ['options.*.value.*.label'],
          availabilityPath: 'qty',
          idPath: 'sku',
        }
      );

      expect(variants).toHaveLength(2);
      expect(variants[0]).toMatchObject({ id: 'V1', options: ['Medium'], stockStatus: 'out_of_stock' });
      expect(variants[1]).toMatchObject({ id: 'V2', options: ['Large'], stockStatus: 'in_stock' });
    });

    it('supports raw JSON response and retailer text availability phrases', () => {
      const rawJson = JSON.stringify({
        items: [
          { id: 'A1', name: 'Red', status: 'Sold out online', price: '19.95' },
          { id: 'A2', name: 'Blue', status: 'Available to ship', price: '21.95' },
        ],
      });

      const variants = extractJsonVariants(
        rawJson,
        {
          sourceType: 'raw',
          variantsPath: 'items',
          optionPaths: ['name'],
          availabilityPath: 'status',
          pricePath: 'price',
          idPath: 'id',
        },
        undefined,
        { pre: [], oos: ['sold out'], is: ['available'] },
        'AUD'
      );

      expect(variants).toHaveLength(2);
      expect(variants[0]).toMatchObject({ id: 'A1', stockStatus: 'out_of_stock', price: 19.95 });
      expect(variants[1]).toMatchObject({ id: 'A2', stockStatus: 'in_stock', price: 21.95 });
    });
  });

  describe('DOM Elements extraction', () => {
    it('extracts variants using elementSelector, labelSelector, outOfStockRule (selector and |aria-disabled), priceSelector, and idSelector', () => {
      const html = `
        <div class="size-selector">
          <button data-sku="S1" data-size="Small" aria-disabled="false">
            <span class="variant-price">$25.00</span>
          </button>
          <button data-sku="S2" data-size="Medium" aria-disabled="true">
            <span class="variant-price">$25.00</span>
          </button>
          <button data-sku="S3" data-size="Large" class="is-sold-out">
            <span class="variant-price">$29.00</span>
          </button>
        </div>
      `;
      const $ = cheerio.load(html);

      const viaAria = extractDomVariants(
        $,
        {
          elementSelector: '.size-selector button',
          labelSelector: '|data-size',
          outOfStockRule: '|aria-disabled',
          priceSelector: '.variant-price',
          idSelector: '|data-sku',
        },
        'USD'
      );

      expect(viaAria[0]).toMatchObject({ id: 'S1', label: 'Small', inStock: true, price: 25 });
      expect(viaAria[1]).toMatchObject({ id: 'S2', label: 'Medium', inStock: false, stockStatus: 'out_of_stock' });

      const viaClass = extractDomVariants(
        $,
        {
          elementSelector: '.size-selector button',
          labelSelector: '|data-size',
          outOfStockRule: '[disabled], .is-sold-out',
          idSelector: '|data-sku',
        },
        'USD'
      );
      expect(viaClass[2]).toMatchObject({ id: 'S3', label: 'Large', inStock: false, stockStatus: 'out_of_stock' });
    });
  });

  describe('Matching, normalization, and scrape resolution rules', () => {
    const sampleVariants = [
      { id: '1', label: 'X Small / Black', options: ['X Small', 'Black'], stockStatus: 'in_stock' as const, inStock: true, price: 30, currency: 'USD' },
      { id: '2', label: 'Small / Black', options: ['Small', 'Black'], stockStatus: 'out_of_stock' as const, inStock: false, price: 25, currency: 'USD' },
      { id: '3', label: 'Small / Blue', options: ['Small', 'Blue'], stockStatus: 'in_stock' as const, inStock: true, price: 28, currency: 'USD' },
      { id: '4', label: 'Small / Green', options: ['Small', 'Green'], stockStatus: 'in_stock' as const, inStock: true, price: 22, currency: 'USD' },
      { id: '5', label: 'X Large / Red', options: ['X Large', 'Red'], stockStatus: 'in_stock' as const, inStock: true, price: 35, currency: 'USD' },
    ];

    it('enforces whole-token matching (Small does not match X Small) and normalizes case/spaces/hyphens/underscores/entities', () => {
      expect(normalizeVariantToken('x-large')).toBe('xlarge');
      expect(normalizeVariantToken('x_large')).toBe('xlarge');
      expect(normalizeVariantToken('XLarge')).toBe('xlarge');
      expect(normalizeVariantToken('X Large')).toBe('xlarge');
      expect(normalizeVariantToken('Black &amp; White')).toBe('black&white');
      expect(normalizeVariantToken('Out of range &#99999999; &#xFFFFFF;')).toBe('outofrange&#99999999;&#xffffff;');

      const smallMatches = matchVariants(sampleVariants, { variantOptions: ['Small'] });
      expect(smallMatches.map(v => v.id)).toEqual(['2', '3', '4']);

      const xLargeViaHyphen = matchVariants(sampleVariants, { variantOptions: ['x-large'] });
      const xLargeViaUnderscore = matchVariants(sampleVariants, { variantOptions: ['x_large'] });
      const xLargeCompact = matchVariants(sampleVariants, { variantOptions: ['XLarge'] });
      expect(xLargeViaHyphen.map(v => v.id)).toEqual(['5']);
      expect(xLargeViaUnderscore.map(v => v.id)).toEqual(['5']);
      expect(xLargeCompact.map(v => v.id)).toEqual(['5']);

      // ID narrows option matches, and falls back to options if the pinned ID rotates/disappears
      expect(matchVariants(sampleVariants, { variantId: '3', variantOptions: ['Small'] }).map(v => v.id)).toEqual(['3']);
      expect(matchVariants(sampleVariants, { variantId: 'ROTATED-ID', variantOptions: ['Small', 'Blue'] }).map(v => v.id)).toEqual(['3']);
    });

    it('resolves multiple matches as in_stock with the lowest in-stock price', () => {
      const res = resolveVariantScrape(sampleVariants, { variantOptions: ['Small'] }, 'schema', 'USD');
      expect(res.status).toBe('matched');
      expect(res.stockStatus).toBe('in_stock');
      expect(res.price).toEqual({ price: 22, currency: 'USD' });
    });

    it('does not claim any status when variants are present on page but none match', () => {
      const res = resolveVariantScrape(sampleVariants, { variantOptions: ['XX Large'] }, 'schema', 'USD');
      expect(res.status).toBe('no_match');
      expect(res.stockStatus).toBeUndefined();
      expect(res.price).toBeUndefined();
    });

    it('reports no_variants_found when no variants are extracted', () => {
      const res = resolveVariantScrape([], { variantOptions: ['Small'] }, 'dom', 'USD');
      expect(res.status).toBe('no_variants_found');
    });

    it('builds distinct variant keys for same URL with different variants', () => {
      expect(buildVariantKey({ variantOptions: ['Small', 'Black'] })).toBe('opts:black|small');
      expect(buildVariantKey({ variantOptions: ['X-Large'] })).toBe('opts:xlarge');
      expect(buildVariantKey({ variantId: 'SKU-1' })).toBe('id:sku-1');
      expect(buildVariantKey(null)).toBe('');
    });
  });

  describe('Variant editing validation & alert suppression', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it('rejects variant edit with 422 when selected variant is not found and keeps previous variant', async () => {
      const { productHistoryService } = await import('../../src/services/domain/product/ProductHistoryService');
      const { productRepository } = await import('../../src/models');
      const scraperModule = await import('../../src/services/scraper');

      vi.spyOn(productRepository, 'findById').mockResolvedValue({
        id: 10,
        user_id: 1,
        url: 'https://example.com/product',
        variant_options: ['Small'],
        variant_id: null,
        variant_label: 'Small',
        variant_key: 'opts:small',
        stock_status: 'in_stock',
      } as any);
      vi.spyOn(productRepository, 'findDuplicateUrl').mockResolvedValue(null);
      const updateSpy = vi.spyOn(productRepository, 'setVariant');

      vi.spyOn(scraperModule, 'scrapeProductWithVoting').mockResolvedValue({
        name: 'Shirt',
        price: null,
        imageUrl: null,
        url: 'https://example.com/product',
        stockStatus: 'out_of_stock',
        aiStatus: null,
        priceCandidates: [],
        needsReview: true,
        failureReason: 'variant_not_found',
        variantChoice: { by: 'user', resolution: {
          status: 'no_match',
          strategy: 'schema',
          totalVariants: 2,
          matchedVariants: [],
          hasVariantPrice: false,
        } },
      });

      await expect(
        productHistoryService.updateProduct(10, 1, { variant_options: ['NonExistent'] })
      ).rejects.toMatchObject({ statusCode: 422 });
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('re-evaluates stock immediately on valid variant edit without firing back-in-stock alerts', async () => {
      const { productHistoryService } = await import('../../src/services/domain/product/ProductHistoryService');
      const { productPersistenceService } = await import('../../src/services/domain/product/ProductPersistenceService');
      const { productNotificationService } = await import('../../src/services/domain/product/notifications');
      const { productRepository } = await import('../../src/models');
      const scraperModule = await import('../../src/services/scraper');

      vi.spyOn(productRepository, 'findById').mockResolvedValue({
        id: 11,
        user_id: 1,
        url: 'https://example.com/product',
        variant_options: ['Small'],
        variant_id: null,
        variant_label: 'Small',
        variant_key: 'opts:small',
        stock_status: 'out_of_stock',
      } as any);
      vi.spyOn(productRepository, 'findDuplicateUrl').mockResolvedValue(null);
      vi.spyOn(productRepository, 'update').mockResolvedValue({ id: 11, user_id: 1 } as any);
      const setVariant = vi.spyOn(productRepository, 'setVariant').mockResolvedValue();
      const saveSpy = vi.spyOn(productPersistenceService, 'saveScrapeResult').mockResolvedValue({
        from: 'out_of_stock',
        to: 'in_stock',
      });
      const backInStockSpy = vi.spyOn(productNotificationService, 'notifyBackInStock');

      vi.spyOn(scraperModule, 'scrapeProductWithVoting').mockResolvedValue({
        name: 'Shirt',
        price: { price: 39.99, currency: 'USD' },
        imageUrl: null,
        url: 'https://example.com/product',
        stockStatus: 'in_stock',
        aiStatus: null,
        priceCandidates: [],
        needsReview: false,
        variantChoice: { by: 'user', resolution: {
          status: 'matched',
          strategy: 'schema',
          totalVariants: 2,
          matchedVariants: [{ id: 'L1', label: 'Large', options: ['Large'], stockStatus: 'in_stock', inStock: true, price: 39.99, currency: 'USD' }],
          stockStatus: 'in_stock',
          price: { price: 39.99, currency: 'USD' },
          hasVariantPrice: true,
        } },
      });

      await productHistoryService.updateProduct(11, 1, { variant_options: ['Large'] });

      expect(setVariant).toHaveBeenCalledWith(11, expect.objectContaining({ variant_key: 'opts:large' }), { startOver: true });
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(backInStockSpy).not.toHaveBeenCalled();
    });
  });

  describe('Heuristic variant strategy detection', () => {
    it('detects WooCommerce, Shopify, and Next.js __NEXT_DATA__ variant strategies', () => {
      const wooVars = JSON.stringify([
        { variation_id: 10, attributes: { attribute_size: 'S' }, is_in_stock: true, display_price: 29 },
      ]).replace(/"/g, '&quot;');
      const wooRes = detectVariantConfigHeuristically(`<form class="variations_form" data-product_variations="${wooVars}"></form>`);
      expect(wooRes?.config.mode).toBe('json');
      expect(wooRes?.config.json?.source).toBe('form.variations_form|data-product_variations');
      expect(wooRes?.variants).toHaveLength(1);

      const shopifyHtml = `<script data-product-json>{"variants":[{"id":99,"option1":"Medium","option2":"Red","available":true,"price":3500}]}</script>`;
      const shopifyRes = detectVariantConfigHeuristically(shopifyHtml);
      expect(shopifyRes?.config.json?.source).toBe('script[data-product-json]');
      expect(shopifyRes?.config.json?.priceDivisor).toBe(100);
      expect(shopifyRes?.variants[0]).toMatchObject({ id: '99', price: 35, inStock: true });

      const nextHtml = `<script id="__NEXT_DATA__">${JSON.stringify({
        props: {
          pageProps: {
            queries: [
              { state: { data: { name: 'Shirt' } } },
              {
                state: {
                  data: {
                    variants: [
                      { id: '1', size: 'S', colour: 'Blue', isBuyable: true, price: 49 },
                      { id: '2', size: 'M', colour: 'Blue', isBuyable: false, price: 49 },
                    ],
                  },
                },
              },
            ],
          },
        },
      })}</script>`;
      const nextRes = detectVariantConfigHeuristically(nextHtml);
      expect(nextRes?.config.json?.source).toBe('script#__NEXT_DATA__');
      expect(nextRes?.config.json?.variantsPath).toBe('props.pageProps.queries.*.state.data.variants');
      expect(nextRes?.variants).toHaveLength(2);
      expect(nextRes?.variants[1]).toMatchObject({ id: '2', inStock: false });
    });

    it('does not take a list of recommended products for variants', () => {
      const related = [1, 2, 3].map(i => ({ id: i, name: `Product ${i}`, price: i * 10, inStock: true }));
      const html = `<script id="__NEXT_DATA__">${JSON.stringify({ props: { related } })}</script>`;
      expect(detectVariantConfigHeuristically(html)).toBeNull();
    });

    it('does not divide a price that already has decimals', () => {
      const read = (price: unknown) => extractJsonVariants(
        JSON.stringify([{ id: 1, option1: 'M', available: true, price }]),
        { sourceType: 'raw', optionPaths: ['option1'], availabilityPath: 'available', pricePath: 'price', priceDivisor: 100 }
      )[0].price;
      expect([read(1999), read('1999'), read('19.99'), read(19.99)]).toEqual([19.99, 19.99, 19.99, 19.99]);
    });

    it('resolves separated price lookup maps via priceMapPath and priceKeyPath', () => {
      const payload = JSON.stringify({
        products: [
          {
            btrOrFdPartNumber: 'MHFG4X/A',
            priceKey: 'indigo-512gb',
            isComingSoon: false,
            dimensions: { color: 'indigo', storage: '512gb' },
          },
        ],
        mainDisplayValues: {
          prices: {
            'indigo-512gb': { price: 1249 },
          },
        },
      });

      const variants = extractJsonVariants(
        payload,
        {
          sourceType: 'raw',
          variantsPath: 'products',
          optionPaths: ['dimensions.*'],
          availabilityPath: 'isComingSoon',
          priceMapPath: 'mainDisplayValues.prices',
          priceKeyPath: 'priceKey',
          idPath: 'btrOrFdPartNumber',
        },
        undefined,
        { pre: [], oos: ['true'], is: ['false'] },
        'AUD'
      );

      expect(variants).toHaveLength(1);
      expect(variants[0]).toMatchObject({
        id: 'MHFG4X/A',
        options: ['indigo', '512gb'],
        price: 1249,
        currency: 'AUD',
      });
    });

    it('rejects adding a product with a variant target when no variant matches on the page', async () => {
      const { productDiscoveryService } = await import('../../src/services/domain/product/add/discovery');
      const { productRepository } = await import('../../src/models');
      const scraperModule = await import('../../src/services/scraper');
      const urlSafety = await import('../../src/utils/system/url-safety');

      vi.spyOn(urlSafety, 'assertUrlIsSafe').mockResolvedValue();
      const createSpy = vi.spyOn(productRepository, 'create');
      vi.spyOn(scraperModule, 'scrapeProductWithVoting').mockResolvedValue({
        name: 'Shirt',
        price: null,
        imageUrl: null,
        url: 'https://example.com/product',
        stockStatus: 'out_of_stock',
        aiStatus: null,
        priceCandidates: [],
        needsReview: true,
        failureReason: 'variant_not_found',
        variantChoice: { by: 'user', resolution: {
          status: 'no_match',
          strategy: 'schema',
          totalVariants: 2,
          matchedVariants: [],
          hasVariantPrice: false,
        } },
      });

      await expect(
        productDiscoveryService.initiateProductDiscovery(1, 'https://example.com/product', null, undefined, undefined, {
          variantOptions: ['Typo'],
        })
      ).rejects.toMatchObject({ statusCode: 422 });
      expect(createSpy).not.toHaveBeenCalled();
    });

    it('validates URL safety when updating a product URL without a variant target', async () => {
      const { productHistoryService } = await import('../../src/services/domain/product/ProductHistoryService');
      const { productRepository } = await import('../../src/models');
      const urlSafety = await import('../../src/utils/system/url-safety');

      vi.restoreAllMocks();
      vi.spyOn(productRepository, 'findById').mockResolvedValue({
        id: 12,
        user_id: 1,
        url: 'https://example.com/old',
        variant_options: null,
        variant_id: null,
        variant_label: null,
        variant_key: '',
        stock_status: 'in_stock',
      } as any);
      const safetySpy = vi.spyOn(urlSafety, 'assertUrlIsSafe').mockRejectedValue(new Error('Unsafe URL'));
      const updateSpy = vi.spyOn(productRepository, 'setVariant');

      await expect(
        productHistoryService.updateProduct(12, 1, { url: 'http://127.0.0.1/secret' })
      ).rejects.toThrow('Unsafe URL');
      expect(safetySpy).toHaveBeenCalledWith('http://127.0.0.1/secret', { policy: 'allow-private-lan' });
      expect(updateSpy).not.toHaveBeenCalled();
    });
  });
});
