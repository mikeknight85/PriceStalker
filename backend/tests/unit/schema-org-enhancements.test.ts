import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as cheerio from 'cheerio';
import { extractJsonLdCandidates } from '../../src/services/scraper/extractors/price-extraction';
import { denoiseDomForExtraction } from '../../src/services/scraper/extractors/dom-denoiser';
import { checkSchemaStock } from '../../src/services/scraper/extractors/stock/schema';
import { extractRetailerFromJsonLd } from '../../src/services/scraper/extractors/retailer/jsonld';
import { extractProductTitle } from '../../src/services/scraper/metadata/title';
import { extractProductImage } from '../../src/services/scraper/metadata/image';
import { resolveJsonLdPath, decodeBasicHtmlEntities } from '../../src/services/scraper/extractors/jsonld-utils';
import { acquireHtml } from '../../src/services/scraper/acquisition/index';
import { acquireStandardHtml } from '../../src/services/scraper/acquisition/standard';
import type { ScrapedProductWithVoting } from '../../src/types/scraper';
import type { RetailerConfig } from '../../src/models';

vi.mock('../../src/utils/cache', () => ({
  settingsCache: {
    getNameSelectors: vi.fn().mockResolvedValue([]),
    getImageSelectors: vi.fn().mockResolvedValue([]),
    getRetailerNameSelectors: vi.fn().mockResolvedValue([]),
    getAISettings: vi.fn().mockResolvedValue({}),
    get: vi.fn().mockResolvedValue('true'),
    getHttpProxyAll: vi.fn().mockResolvedValue(false),
    getScraperProxy: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../src/services/scraper/acquisition/standard', () => ({
  acquireStandardHtml: vi.fn(),
  BotChallengeError: class BotChallengeError extends Error {},
}));

describe('Schema.org easy wins', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Tolerant JSON-LD script matching & parsing + denoiser preservation', () => {
    it('parses application/ld+json with charset, uppercase TYPE, BOM, CDATA (/* */ and //), and trailing commas', () => {
      const payload = `\uFEFF// <![CDATA[\n{\n  "@context": "https://schema.org",\n  "@type": "Product",\n  "offers": {\n    "@type": "Offer",\n    "price": "199.95",\n    "priceCurrency": "USD",\n  },\n}\n// ]]>`;
      const blockCommentPayload = `/* <![CDATA[ */\n{ "@type": "Product", "offers": { "@type": "Offer", "price": "59.00", "priceCurrency": "CAD" } }\n/* ]]> */`;
      const html = `
        <html>
          <head>
            <script TYPE="APPLICATION/LD+JSON; charset=utf-8">${payload}</script>
            <script type="application/ld+json">${blockCommentPayload}</script>
          </head>
          <body><h1>Test</h1></body>
        </html>
      `;
      const $ = cheerio.load(html);
      const candidates = extractJsonLdCandidates($);
      expect(candidates).toEqual([
        { price: 199.95, currency: 'USD', method: 'json-ld', confidence: 0.95 },
        { price: 59, currency: 'CAD', method: 'json-ld', confidence: 0.95 },
      ]);
    });

    it('preserves charset-tagged JSON-LD scripts through denoiseDomForExtraction', () => {
      const html = `
        <html>
          <body>
            <header>
              <script type="application/ld+json; charset=utf-8">
                { "@type": "Product", "offers": { "@type": "Offer", "price": "49.00", "priceCurrency": "EUR" } }
              </script>
            </header>
            <main><p>Product</p></main>
          </body>
        </html>
      `;
      const $ = cheerio.load(html);
      denoiseDomForExtraction($);
      const candidates = extractJsonLdCandidates($);
      expect(candidates).toEqual([
        { price: 49, currency: 'EUR', method: 'json-ld', confidence: 0.95 },
      ]);
    });
  });

  describe('Ignored Schema.org noise keys and types', () => {
    it('skips isRelatedTo, isSimilarTo, addOn, ItemList, BreadcrumbList, Review, and shippingDetails', () => {
      const html = `
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "BreadcrumbList",
              "itemListElement": [{ "@type": "ListItem", "name": "Home", "price": "1.00" }]
            },
            {
              "@type": "ItemList",
              "itemListElement": [
                { "@type": "Product", "name": "Carousel Item", "offers": { "@type": "Offer", "price": "9.99", "priceCurrency": "USD", "availability": "https://schema.org/InStock" } }
              ]
            },
            {
              "@type": "Product",
              "name": "Primary Laptop",
              "offers": {
                "@type": "Offer",
                "price": "1299.00",
                "priceCurrency": "USD",
                "availability": "https://schema.org/OutOfStock",
                "shippingDetails": { "@type": "OfferShippingDetails", "shippingRate": { "value": "15.00" } },
                "addOn": { "@type": "Offer", "price": "29.00", "priceCurrency": "USD", "availability": "https://schema.org/InStock" }
              },
              "isRelatedTo": {
                "@type": "Product",
                "name": "Related Mouse",
                "offers": { "@type": "Offer", "price": "25.00", "priceCurrency": "USD", "availability": "https://schema.org/InStock" }
              },
              "isSimilarTo": {
                "@type": "Product",
                "offers": { "@type": "Offer", "price": "999.00", "priceCurrency": "USD" }
              },
              "review": {
                "@type": "Review",
                "itemReviewed": { "@type": "Product", "offers": { "@type": "Offer", "price": "50.00", "priceCurrency": "USD" } }
              }
            }
          ]
        }
        </script>
      `;
      const $ = cheerio.load(html);
      const prices = extractJsonLdCandidates($);
      expect(prices).toEqual([
        { price: 1299, currency: 'USD', method: 'json-ld', confidence: 0.95 },
      ]);

      const stock = checkSchemaStock($);
      expect(stock).toHaveLength(1);
      expect(stock[0].value).toBe('out_of_stock');
    });
  });

  describe('Dot/bracket path resolution and prototype safety', () => {
    it('resolves nested jsonld_price_key paths without leaking fallback Offer.price or sibling offers', () => {
      const htmlSale = `
        <script type="application/ld+json">
        {
          "@type": "Product",
          "offers": {
            "@type": "Offer",
            "price": "299.00",
            "salePrice": "199.00",
            "priceCurrency": "USD"
          }
        }
        </script>
      `;
      expect(extractJsonLdCandidates(cheerio.load(htmlSale), undefined, 'offers.salePrice')).toEqual([
        { price: 199, currency: 'USD', method: 'json-ld', confidence: 0.95 },
      ]);

      const htmlIndexed = `
        <script type="application/ld+json">
        {
          "@type": "Product",
          "offers": [
            { "@type": "Offer", "priceCurrency": "AUD", "pricing": { "salePrice": "249.00" } },
            { "@type": "Offer", "priceCurrency": "AUD", "price": "399.00" }
          ]
        }
        </script>
      `;
      expect(extractJsonLdCandidates(cheerio.load(htmlIndexed), undefined, 'offers[0].pricing.salePrice')).toEqual([
        { price: 249, currency: 'AUD', method: 'json-ld', confidence: 0.95 },
      ]);
    });

    it('blocks unsafe prototype path segments', () => {
      const obj = { name: 'Safe' };
      expect(resolveJsonLdPath(obj, '__proto__.polluted')).toBeUndefined();
      expect(resolveJsonLdPath(obj, 'constructor.prototype')).toBeUndefined();
    });
  });

  describe('priceSpecification filtering and priceType mapping', () => {
    it('filters unit-rate, installment, bulk tier, and delivery specs; maps SRP/MSRP/ListPrice/StrikethroughPrice to original-price', () => {
      const html = `
        <script type="application/ld+json">
        {
          "@type": "Product",
          "offers": {
            "@type": "Offer",
            "priceCurrency": "USD",
            "priceSpecification": [
              { "@type": "UnitPriceSpecification", "price": "199.00", "priceCurrency": "USD", "referenceQuantity": { "@type": "QuantitativeValue", "value": 1, "unitCode": "C62" } },
              { "@type": "UnitPriceSpecification", "price": "2.50", "referenceQuantity": { "@type": "QuantitativeValue", "value": 100, "unitCode": "GRM" } },
              { "@type": "UnitPriceSpecification", "price": "12.50", "referenceQuantity": { "@type": "QuantitativeValue", "value": 1, "unitCode": "KGM" } },
              { "@type": "UnitPriceSpecification", "price": "19.99", "billingDuration": 12, "billingIncrement": 1 },
              { "@type": "UnitPriceSpecification", "price": "150.00", "eligibleQuantity": { "@type": "QuantitativeValue", "minValue": 10 } },
              { "@type": "DeliveryChargeSpecification", "price": "12.00" },
              { "@type": "UnitPriceSpecification", "price": "249.00", "priceType": "https://schema.org/SRP" },
              { "@type": "UnitPriceSpecification", "price": "259.00", "priceType": "https://schema.org/MSRP" },
              { "@type": "UnitPriceSpecification", "price": "229.00", "priceType": "https://schema.org/StrikethroughPrice" }
            ]
          }
        }
        </script>
      `;
      const $ = cheerio.load(html);
      const candidates = extractJsonLdCandidates($);
      expect(candidates).toEqual([
        { price: 199, currency: 'USD', method: 'json-ld', confidence: 0.95 },
        { price: 249, currency: 'USD', method: 'original-price', confidence: 0.95 },
        { price: 259, currency: 'USD', method: 'original-price', confidence: 0.95 },
        { price: 229, currency: 'USD', method: 'original-price', confidence: 0.95 },
      ]);
    });
  });

  describe('checkSchemaStock blind spots', () => {
    it.each([
      ['https://schema.org/PreSale', 'pre_order'],
      ['https://schema.org/InStoreOnly', 'in_stock'],
      ['LimitedAvailability', 'in_stock'],
      ['OnlineOnly', 'in_stock'],
      ['https://schema.org/BackOrder', 'out_of_stock'],
      ['https://schema.org/Reserved', 'out_of_stock'],
      ['Reserved', 'out_of_stock'],
    ])('maps %s to %s', (availability, expected) => {
      const $ = cheerio.load(`
        <script type="application/ld+json">
          { "@type": ["Offer"], "availability": "${availability}" }
        </script>
      `);
      const candidates = checkSchemaStock($);
      expect(candidates).toHaveLength(1);
      expect(candidates[0].value).toBe(expected);
    });

    it('does not false-match "Rights reserved" in Microdata [itemprop="availability"]', () => {
      const $ = cheerio.load(`<span itemprop="availability">All rights reserved</span>`);
      const candidates = checkSchemaStock($);
      expect(candidates).toHaveLength(1);
      expect(candidates[0].value).toBe('unknown');
    });

    it('reads text-only Microdata [itemprop="availability"]', () => {
      const $ = cheerio.load(`<span itemprop="availability">In Stock</span>`);
      const candidates = checkSchemaStock($);
      expect(candidates).toHaveLength(1);
      expect(candidates[0].method).toBe('schema.org');
      expect(candidates[0].value).toBe('in_stock');
    });

    it('matches path-only variant URLs without breaking shared-path Shopify base URLs', () => {
      const $pathVariants = cheerio.load(`
        <script type="application/ld+json">
        {
          "@type": "Product",
          "offers": [
            { "@type": "Offer", "sku": "S-BLK", "url": "/products/shoe-black-10", "availability": "https://schema.org/OutOfStock" },
            { "@type": "Offer", "sku": "S-WHT", "url": "/products/shoe-white-11", "availability": "https://schema.org/InStock" }
          ]
        }
        </script>
      `);
      expect(checkSchemaStock($pathVariants, 'https://shop.example/products/shoe-black-10/')[0]?.value).toBe('out_of_stock');
      expect(checkSchemaStock($pathVariants, 'https://shop.example/products/shoe-white-11')[0]?.value).toBe('in_stock');

      // Base URL on Shopify shared pathname still resolves to in_stock across variants
      const $shopify = cheerio.load(`
        <script type="application/ld+json">
        {
          "@type": "Product",
          "offers": [
            { "@type": "Offer", "sku": "J-S", "url": "/products/jacket?variant=101", "availability": "https://schema.org/OutOfStock" },
            { "@type": "Offer", "sku": "J-M", "url": "/products/jacket?variant=102", "availability": "https://schema.org/InStock" }
          ]
        }
        </script>
      `);
      expect(checkSchemaStock($shopify, 'https://shop.example/products/jacket')[0]?.value).toBe('in_stock');
    });
  });

  describe('extractRetailerFromJsonLd', () => {
    it('handles array @type, OnlineStore/LocalBusiness, nested sellers, and never falls back to Product.brand', () => {
      const $org = cheerio.load(`
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@graph": [
            { "@type": ["Organization", "OnlineStore"], "name": "ShopCo" },
            { "@type": "Product", "name": "GPU", "brand": { "@type": "Brand", "name": "NVIDIA" } }
          ]
        }
        </script>
      `);
      const orgRes = extractRetailerFromJsonLd($org);
      expect(orgRes.name).toBe('ShopCo');
      expect(orgRes.candidates.some(c => c.value === 'NVIDIA')).toBe(false);

      const $brandOnly = cheerio.load(`
        <script type="application/ld+json">
        {
          "@type": "Product",
          "name": "Case",
          "brand": { "@type": "Brand", "name": "Lian-Li" },
          "offers": {
            "@type": "AggregateOffer",
            "offers": [
              { "@type": "Offer", "seller": { "@type": "Organization", "name": "Digitec" } }
            ]
          }
        }
        </script>
      `);
      const sellerRes = extractRetailerFromJsonLd($brandOnly);
      expect(sellerRes.name).toBe('Digitec');
      expect(sellerRes.candidates.some(c => c.value === 'Lian-Li')).toBe(false);
    });
  });

  describe('Title and Image JSON-LD enhancements', () => {
    it('decodes HTML entities and supports ProductGroup + dot-path jsonld_name_key', async () => {
      const html = `
        <html>
          <head>
            <script type="application/ld+json">
            {
              "@type": "ProductGroup",
              "meta": { "title": "Widget &amp; Co &quot;Pro&#39;s&quot; Edition" }
            }
            </script>
          </head>
          <body></body>
        </html>
      `;
      const $ = cheerio.load(html);
      const result = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
      await extractProductTitle(
        $,
        { domain: 'example.com', name: 'Example', jsonld_name_key: 'meta.title' } as unknown as RetailerConfig,
        [],
        result
      );
      expect(result.name).toBe('Widget & Co "Pro\'s" Edition');
      expect(decodeBasicHtmlEntities('&lt;test&gt;&nbsp;&#x27;ok&#39;')).toBe("<test> 'ok'");
    });

    it('extracts all images from ProductGroup and image[] array so valid entries follow broken directories', async () => {
      const html = `
        <html>
          <head>
            <script type="application/ld+json">
            {
              "@type": "ProductGroup",
              "name": "Shoes",
              "image": [
                "/assets/dam/shoes/",
                { "@type": "ImageObject", "url": "https://cdn.example.com/hero_1200x1200.jpg" }
              ]
            }
            </script>
          </head>
          <body></body>
        </html>
      `;
      const $ = cheerio.load(html);
      const result = { imageCandidates: [] } as unknown as ScrapedProductWithVoting;
      await extractProductImage(
        $,
        { domain: 'example.com' } as unknown as RetailerConfig,
        [],
        result,
        'https://example.com/shoes'
      );
      expect(result.imageUrl).toBe('https://cdn.example.com/hero_1200x1200.jpg');
      expect(result.imageCandidates?.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('Soft-404 ProductGroup & charset JSON-LD', () => {
    it('does not throw PageNotAvailableError when noindex page has ProductGroup JSON-LD with charset', async () => {
      vi.mocked(acquireStandardHtml).mockResolvedValueOnce(`
        <html>
          <head>
            <meta name="robots" content="noindex" />
            <script type="application/ld+json; charset=utf-8">
              { "@type": "ProductGroup", "name": "iPad Pro" }
            </script>
          </head>
          <body><h1>iPad Pro</h1></body>
        </html>
      `);

      const res = await acquireHtml({
        url: 'https://example.com/ipad',
        domain: 'example.com',
        extractionSteps: [],
      });

      expect(res.html).toContain('ProductGroup');
    });
  });
});
