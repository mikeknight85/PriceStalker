import { describe, it, expect, vi } from 'vitest';
import * as cheerio from 'cheerio';
import { extractProductTitle } from '../../src/services/scraper/metadata/title';
import { ScrapedProductWithVoting } from '../../src/types/scraper';

// Mock settingsCache to avoid DB connections in unit tests
vi.mock('../../src/utils/cache', () => ({
  settingsCache: {
    getNameSelectors: vi.fn().mockResolvedValue([]),
    getAISettings: vi.fn().mockResolvedValue({}),
    getRetailerNameSelectors: vi.fn().mockResolvedValue([]),
  }
}));

describe('extractProductTitle Unit Tests', () => {
  it('should strip retailer name from the end of the title', async () => {
    const html = `<html><head><title>Awesome Product - MyRetailer</title></head><body></body></html>`;
    const $ = cheerio.load(html);
    const domainConfig = { domain: 'myretailer.com', name: 'MyRetailer', retailer_name_selectors: [] } as any;
    const result = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    const steps: string[] = [];

    // Mock retailerName resolution
    result.retailerName = 'MyRetailer';

    await extractProductTitle($, domainConfig, steps, result);
    expect(result.name).toBe('Awesome Product');
  });

  it('should strip retailer name from the start of the title', async () => {
    const html = `<html><head><title>MyRetailer - Awesome Product</title></head><body></body></html>`;
    const $ = cheerio.load(html);
    const domainConfig = { domain: 'myretailer.com', name: 'MyRetailer', retailer_name_selectors: [] } as any;
    const result = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    const steps: string[] = [];

    // Mock retailerName resolution
    result.retailerName = 'MyRetailer';

    await extractProductTitle($, domainConfig, steps, result);
    expect(result.name).toBe('Awesome Product');
  });

  it('prefers ProductGroup.name over hasVariant[0].name in JSON-LD', async () => {
    const html = `
      <html>
        <head>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "ProductGroup",
            "name": "iPad Pro",
            "hasVariant": [
              {
                "@type": "Product",
                "name": "13-inch iPad Pro Wi-Fi + Cellular 1TB with standard glass — Space Black"
              }
            ]
          }
          </script>
        </head>
        <body></body>
      </html>
    `;
    const $ = cheerio.load(html);
    const domainConfig = { domain: 'apple.com', name: 'Apple', retailer_name_selectors: [] } as any;
    const result = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    const steps: string[] = [];

    await extractProductTitle($, domainConfig, steps, result);
    expect(result.name).toBe('iPad Pro');
  });

  it('supports array @type on ProductGroup and falls back to Product when ProductGroup.name is generic', async () => {
    const htmlArrayType = `
      <html><head>
        <script type="application/ld+json">
        {
          "@type": ["ProductGroup", "Product"],
          "name": "MacBook Pro",
          "hasVariant": [{ "@type": "Product", "name": "16-inch M4 Max" }]
        }
        </script>
      </head><body></body></html>
    `;
    const res1 = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle(cheerio.load(htmlArrayType), { domain: 'apple.com', name: 'Apple', retailer_name_selectors: [] } as any, [], res1);
    expect(res1.name).toBe('MacBook Pro');

    const htmlGenericGroup = `
      <html><head>
        <script type="application/ld+json">
        {
          "@type": "ProductGroup",
          "name": "Unknown Product",
          "hasVariant": [{ "@type": "Product", "name": "Actual Product Title" }]
        }
        </script>
      </head><body></body></html>
    `;
    const res2 = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle(cheerio.load(htmlGenericGroup), { domain: 'apple.com', name: 'Apple', retailer_name_selectors: [] } as any, [], res2);
    expect(res2.name).toBe('Actual Product Title');
  });
});
