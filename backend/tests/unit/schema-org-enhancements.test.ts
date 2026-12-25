import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as cheerio from 'cheerio';
import { extractJsonLdCandidates } from '../../src/services/scraper/extractors/price-extraction';
import { extractMicrodataPriceCandidates } from '../../src/services/scraper/extractors/microdata-utils';
import { findPriceConsensus } from '../../src/services/scraper/arbitrators/consensus';
import { runConsensusPhase } from '../../src/services/scraper/orchestration/consensus';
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
        { price: 1299, currency: 'USD', method: 'json-ld', context: 'OutOfStock', confidence: 0.95 },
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
        { price: 249, currency: 'USD', method: 'original-price', context: 'SRP (JSON-LD)', confidence: 0.95 },
        { price: 259, currency: 'USD', method: 'original-price', context: 'MSRP (JSON-LD)', confidence: 0.95 },
        { price: 229, currency: 'USD', method: 'original-price', context: 'StrikethroughPrice (JSON-LD)', confidence: 0.95 },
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

  describe('@graph @id reference resolution', () => {
    it('resolves @id-linked offers, sellers, publishers, and ImageObject across @graph without duplicating stock offers', async () => {
      const html = `
        <html>
          <head>
            <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "WebSite",
                  "publisher": { "@id": "#org" }
                },
                {
                  "@type": "Organization",
                  "@id": "#org",
                  "name": "Example Shop"
                },
                {
                  "@type": "ImageObject",
                  "@id": "#primaryimage",
                  "url": "https://cdn.example.com/linked-hero.jpg"
                },
                {
                  "@type": "Product",
                  "name": "Linked Laptop",
                  "image": { "@id": "#primaryimage" },
                  "offers": [{ "@id": "#offer-1" }]
                },
                {
                  "@type": "Offer",
                  "@id": "#offer-1",
                  "price": "899.00",
                  "priceCurrency": "USD",
                  "availability": "https://schema.org/OutOfStock",
                  "seller": { "@id": "#org" }
                }
              ]
            }
            </script>
          </head>
          <body></body>
        </html>
      `;
      const $ = cheerio.load(html);

      const prices = extractJsonLdCandidates($);
      expect(prices).toEqual([
        { price: 899, currency: 'USD', method: 'json-ld', context: 'Example Shop · OutOfStock', confidence: 0.95 },
      ]);

      const stock = checkSchemaStock($);
      expect(stock).toHaveLength(1);
      expect(stock[0].value).toBe('out_of_stock');

      const retailer = extractRetailerFromJsonLd($);
      expect(retailer.name).toBe('Example Shop');
      expect(retailer.candidates.some(c => c.method === 'json-ld (seller)' && c.value === 'Example Shop')).toBe(true);

      const imgResult = { imageCandidates: [] } as unknown as ScrapedProductWithVoting;
      await extractProductImage(
        $,
        { domain: 'example.com' } as unknown as RetailerConfig,
        [],
        imgResult,
        'https://example.com/laptop'
      );
      expect(imgResult.imageUrl).toBe('https://cdn.example.com/linked-hero.jpg');
    });

    it('handles circular @id references safely without infinite recursion', () => {
      const html = `
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@graph": [
            { "@id": "#a", "@type": "Product", "offers": { "@id": "#b" } },
            { "@id": "#b", "@type": "Offer", "price": "49.00", "priceCurrency": "USD", "availability": "https://schema.org/InStock", "itemOffered": { "@id": "#a" } }
          ]
        }
        </script>
      `;
      const $ = cheerio.load(html);
      expect(extractJsonLdCandidates($)).toEqual([
        { price: 49, currency: 'USD', method: 'json-ld', context: 'InStock', confidence: 0.95 },
      ]);
      expect(checkSchemaStock($)[0].value).toBe('in_stock');
    });
  });

  describe('SalePrice priceSpecification & validity windows', () => {
    it('prefers active SalePrice over regular Offer.price and emits regular price as original-price', () => {
      const html = `
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "Product",
          "offers": {
            "@type": "Offer",
            "price": "199.99",
            "priceCurrency": "USD",
            "priceSpecification": [
              {
                "@type": "UnitPriceSpecification",
                "price": "149.99",
                "priceType": "https://schema.org/SalePrice",
                "validThrough": "2099-12-31"
              }
            ]
          }
        }
        </script>
      `;
      const $ = cheerio.load(html);
      const candidates = extractJsonLdCandidates($);
      expect(candidates).toEqual([
        { price: 149.99, currency: 'USD', method: 'json-ld', context: 'SalePrice', confidence: 0.95 },
        { price: 199.99, currency: 'USD', method: 'original-price', context: 'JSON-LD (schema.org)', confidence: 0.95 },
      ]);
    });

    it('ignores expired SalePrice validThrough (ISO and YYYY-MM-DD) and future validFrom so regular price wins', () => {
      const html = `
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "Product",
          "offers": {
            "@type": "Offer",
            "price": "199.99",
            "priceCurrency": "USD",
            "priceSpecification": [
              {
                "@type": "UnitPriceSpecification",
                "price": "99.99",
                "priceType": "https://schema.org/SalePrice",
                "validThrough": "2020-01-01"
              },
              {
                "@type": "UnitPriceSpecification",
                "price": "89.99",
                "priceType": "https://schema.org/SalePrice",
                "validThrough": "2020-01-01T00:00:00Z"
              },
              {
                "@type": "UnitPriceSpecification",
                "price": "79.99",
                "priceType": "https://schema.org/SalePrice",
                "validFrom": "2099-01-01"
              }
            ]
          }
        }
        </script>
      `;
      const $ = cheerio.load(html);
      const candidates = extractJsonLdCandidates($);
      expect(candidates).toEqual([
        { price: 199.99, currency: 'USD', method: 'json-ld', confidence: 0.95 },
      ]);
    });

    it('keeps date-only validThrough active through the end of today UTC', () => {
      const todayUtc = new Date().toISOString().slice(0, 10);
      const html = `
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "Product",
          "offers": {
            "@type": "Offer",
            "price": "120.00",
            "priceCurrency": "USD",
            "priceSpecification": {
              "@type": "UnitPriceSpecification",
              "price": "95.00",
              "priceType": "https://schema.org/SalePrice",
              "validThrough": "${todayUtc}"
            }
          }
        }
        </script>
      `;
      const $ = cheerio.load(html);
      const candidates = extractJsonLdCandidates($);
      expect(candidates).toEqual([
        { price: 95, currency: 'USD', method: 'json-ld', context: 'SalePrice', confidence: 0.95 },
        { price: 120, currency: 'USD', method: 'original-price', context: 'JSON-LD (schema.org)', confidence: 0.95 },
      ]);
    });
  });

  describe('Variant-aware JSON-LD price selection', () => {
    it('selects only the matching ProductGroup.hasVariant price for targetUrl (including @id links)', () => {
      const html = `
        <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "ProductGroup",
              "name": "Trail Shoe",
              "hasVariant": [{ "@id": "#v-blk" }, { "@id": "#v-wht" }]
            },
            {
              "@type": "Product",
              "@id": "#v-blk",
              "sku": "SHOE-BLK",
              "url": "https://shop.example.com/shoe?variant=blk",
              "offers": { "@type": "Offer", "price": "110.00", "priceCurrency": "USD" }
            },
            {
              "@type": "Product",
              "@id": "#v-wht",
              "sku": "SHOE-WHT",
              "url": "https://shop.example.com/shoe?variant=wht",
              "offers": { "@type": "Offer", "price": "135.00", "priceCurrency": "USD" }
            }
          ]
        }
        </script>
      `;
      const $ = cheerio.load(html);
      const matched = extractJsonLdCandidates($, undefined, 'price', undefined, 'https://shop.example.com/shoe?variant=wht');
      expect(matched).toEqual([
        { price: 135, currency: 'USD', method: 'json-ld', context: 'SKU: SHOE-WHT', confidence: 0.95 },
      ]);

      const unmatched = extractJsonLdCandidates($, undefined, 'price', undefined, 'https://shop.example.com/shoe');
      expect(unmatched).toHaveLength(2);
    });

    it('selects only the matching Offer in offers[] by distinct pathname without collapsing identical marketplace paths', () => {
      const variantHtml = `
        <script type="application/ld+json">
        {
          "@type": "Product",
          "offers": [
            { "@type": "Offer", "url": "/p/shirt-small", "price": "20.00", "priceCurrency": "USD" },
            { "@type": "Offer", "url": "/p/shirt-large", "price": "25.00", "priceCurrency": "USD" }
          ]
        }
        </script>
      `;
      const $v = cheerio.load(variantHtml);
      expect(extractJsonLdCandidates($v, undefined, 'price', undefined, 'https://shop.example.com/p/shirt-large')).toEqual([
        { price: 25, currency: 'USD', method: 'json-ld', confidence: 0.95 },
      ]);

      const marketplaceHtml = `
        <script type="application/ld+json">
        {
          "@type": "Product",
          "offers": [
            { "@type": "Offer", "url": "/p/shirt", "price": "20.00", "priceCurrency": "USD", "seller": { "name": "Seller A" } },
            { "@type": "Offer", "url": "/p/shirt", "price": "25.00", "priceCurrency": "USD", "seller": { "name": "Seller B" } }
          ]
        }
        </script>
      `;
      const $m = cheerio.load(marketplaceHtml);
      expect(extractJsonLdCandidates($m, undefined, 'price', undefined, 'https://shop.example.com/p/shirt')).toHaveLength(2);
    });
  });

  describe('Scoped Schema.org Microdata extraction & consensus/OOS integration', () => {
    it('extracts scoped Product/Offer microdata price+currency and ignores related/review/unscoped microdata', () => {
      const html = `
        <div>
          <span itemprop="price" content="999.00">999.00</span>
          <div itemprop="isRelatedTo" itemscope itemtype="https://schema.org/Product">
            <span itemprop="price" content="19.00">$19.00</span>
            <meta itemprop="priceCurrency" content="USD" />
            <link itemprop="availability" href="https://schema.org/InStock" />
          </div>
          <div itemscope itemtype="https://schema.org/Product">
            <span itemprop="name">Main Widget</span>
            <div itemprop="offers" itemscope itemtype="https://schema.org/Offer">
              <meta itemprop="priceCurrency" content="EUR" />
              <span itemprop="price" content="249.50">249,50 €</span>
              <link itemprop="availability" href="https://schema.org/OutOfStock" />
            </div>
          </div>
        </div>
      `;
      const $ = cheerio.load(html);

      const microdata = extractMicrodataPriceCandidates($, 'USD', 'de-DE');
      expect(microdata).toEqual([
        { price: 249.5, currency: 'EUR', method: 'schema-microdata', context: 'OutOfStock', confidence: 0.9 },
      ]);

      const stock = checkSchemaStock($);
      expect(stock[0].value).toBe('out_of_stock');
    });

    it('ranks schema-microdata (1.5) below custom-css (2.5) and json-ld (2.0), above generic-css (0.2), and nullifies when OOS & uncorroborated', async () => {
      const consensusVsJsonLd = findPriceConsensus([
        { price: 100, currency: 'USD', method: 'schema-microdata', confidence: 0.9 },
        { price: 120, currency: 'USD', method: 'json-ld', confidence: 0.95 },
      ]);
      expect(consensusVsJsonLd.price?.price).toBe(120);

      const consensusVsGeneric = findPriceConsensus([
        { price: 100, currency: 'USD', method: 'schema-microdata', confidence: 0.9 },
        { price: 50, currency: 'USD', method: 'generic-css', confidence: 0.6 },
      ]);
      expect(consensusVsGeneric.price?.price).toBe(100);
      expect(consensusVsGeneric.hasConsensus).toBe(true);

      const oosResult: ScrapedProductWithVoting = {
        name: 'Widget',
        price: null,
        imageUrl: null,
        url: 'https://example.com/widget',
        stockStatus: 'out_of_stock',
        aiStatus: null,
        priceCandidates: [{ price: 100, currency: 'USD', method: 'schema-microdata', confidence: 0.9 }],
        needsReview: false,
      };
      await runConsensusPhase(
        {
          allCandidates: oosResult.priceCandidates,
          $: cheerio.load('<div></div>'),
          url: oosResult.url,
          extractionSteps: [],
        },
        oosResult
      );
      expect(oosResult.price).toBeNull();
      expect(oosResult.needsReview).toBe(true);
      expect(oosResult.reviewReason).toBe('oos_guardrail');
    });
  });

  describe('MadeToOrder & AggregateOffer.offerCount stock edge cases', () => {
    it('maps MadeToOrder to in_stock and AggregateOffer with offerCount=0 to out_of_stock when no child offers exist', () => {
      const madeToOrderHtml = `
        <script type="application/ld+json">
        { "@type": "Product", "offers": { "@type": "Offer", "availability": "https://schema.org/MadeToOrder" } }
        </script>
      `;
      expect(checkSchemaStock(cheerio.load(madeToOrderHtml))[0].value).toBe('in_stock');

      const zeroOffersHtml = `
        <script type="application/ld+json">
        { "@type": "Product", "offers": { "@type": "AggregateOffer", "offerCount": 0, "lowPrice": "49.00" } }
        </script>
      `;
      expect(checkSchemaStock(cheerio.load(zeroOffersHtml))[0].value).toBe('out_of_stock');

      const explicitAvailHtml = `
        <script type="application/ld+json">
        { "@type": "Product", "offers": { "@type": "AggregateOffer", "offerCount": 0, "availability": "https://schema.org/InStock" } }
        </script>
      `;
      expect(checkSchemaStock(cheerio.load(explicitAvailHtml))[0].value).toBe('in_stock');
    });
  });
});
