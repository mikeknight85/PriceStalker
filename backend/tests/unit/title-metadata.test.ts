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

  it('should strip pipe and domain-style retailer suffixes even without an exact retailerName match', async () => {
    const html = `<html><head><title>Sony WH-1000XM5 Headphones | Electronics | Best Deals</title></head><body></body></html>`;
    const $ = cheerio.load(html);
    const domainConfig = { domain: 'example.com.au', name: 'example.com.au', retailer_name_selectors: [] } as any;
    const result = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    const steps: string[] = [];

    await extractProductTitle($, domainConfig, steps, result);
    expect(result.name).toBe('Sony WH-1000XM5 Headphones');
  });

  it('should not split general hyphenated product names on " - "', async () => {
    const html = `<html><head><title>Widget Pro - Buy Online Edition</title></head><body></body></html>`;
    const $ = cheerio.load(html);
    const domainConfig = { domain: 'store.com.au', name: 'Store', retailer_name_selectors: [] } as any;
    const res = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle($, domainConfig, [], res);
    expect(res.name).toBe('Widget Pro - Buy Online Edition');
  });

  it('should strip trailing colon retailer suffix and preserve spaces between child elements', async () => {
    const htmlColon = `<html><head><title>Mini Speaker: Amazon.com.au</title></head><body></body></html>`;
    const $colon = cheerio.load(htmlColon);
    const resColon = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle($colon, { domain: 'amazon.com.au', name: 'Amazon.com.au', retailer_name_selectors: [] } as any, [], resColon);
    expect(resColon.name).toBe('Mini Speaker');

    const htmlSpans = `<html><body><h1 class="pdp-title"><span>Australian House &amp; Garden</span><span>Cotton Towel</span></h1></body></html>`;
    const $spans = cheerio.load(htmlSpans);
    const resSpans = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle($spans, { domain: 'myer.com.au', name: 'Myer', name_selectors: ['.pdp-title'], retailer_name_selectors: [] } as any, [], resSpans);
    expect(resSpans.name).toBe('Australian House & Garden Cotton Towel');
  });

  it('should preserve weight, size, or pack count after pipe while still stripping retailer suffix', async () => {
    const html = `<html><head><title>Cadbury Favourites Chocolate Gift Box | 265g | Woolworths</title></head><body></body></html>`;
    const $ = cheerio.load(html);
    const res = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle($, { domain: 'woolworths.com.au', name: 'Woolworths', retailer_name_selectors: [] } as any, [], res);
    expect(res.name).toBe('Cadbury Favourites Chocolate Gift Box | 265g');
  });

  it('should preserve middle size segment when non-retailer noise trails, and match spaced/hyphenated retailer names', async () => {
    const htmlSizeTrail = `<html><head><title>Product Name | 265g | Buy Online</title></head><body></body></html>`;
    const $sizeTrail = cheerio.load(htmlSizeTrail);
    const resSizeTrail = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle($sizeTrail, { domain: 'example.com', name: 'Example', retailer_name_selectors: [] } as any, [], resSizeTrail);
    expect(resSizeTrail.name).toBe('Product Name | 265g');

    const htmlBrand = `<html><head><title>JB Hi-Fi | Sony WH-1000XM5</title></head><body></body></html>`;
    const $brand = cheerio.load(htmlBrand);
    const resBrand = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle($brand, { domain: 'jbhifi.com.au', name: 'jbhifi.com.au', retailer_name_selectors: [] } as any, [], resBrand);
    expect(resBrand.name).toBe('Sony WH-1000XM5');
  });

  it('should not strip brand-owned product titles at parts[0] or match short tokens like JB against JBL', async () => {
    const htmlBunnings = `<html><head><title>Bunnings 20L Pail Bucket - Bucket</title></head><body></body></html>`;
    const $bunnings = cheerio.load(htmlBunnings);
    const resBunnings = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    resBunnings.retailerName = 'Bunnings';
    await extractProductTitle($bunnings, { domain: 'bunnings.com.au', name: 'Bunnings', retailer_name_selectors: [] } as any, [], resBunnings);
    expect(resBunnings.name).toBe('Bunnings 20L Pail Bucket - Bucket');

    const htmlSony = `<html><head><title>Sony WH-1000XM5 - Midnight Black</title></head><body></body></html>`;
    const $sony = cheerio.load(htmlSony);
    const resSony = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    resSony.retailerName = 'Sony';
    await extractProductTitle($sony, { domain: 'sony.com.au', name: 'Sony', retailer_name_selectors: [] } as any, [], resSony);
    expect(resSony.name).toBe('Sony WH-1000XM5 - Midnight Black');

    const htmlApple = `<html><head><title>Apple iPad Air | 256GB</title></head><body></body></html>`;
    const $apple = cheerio.load(htmlApple);
    const resApple = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    resApple.retailerName = 'Apple';
    await extractProductTitle($apple, { domain: 'apple.com', name: 'Apple', retailer_name_selectors: [] } as any, [], resApple);
    expect(resApple.name).toBe('Apple iPad Air | 256GB');

    const htmlJbl = `<html><head><title>JBL Boombox 4 | Electronics</title></head><body></body></html>`;
    const $jbl = cheerio.load(htmlJbl);
    const resJbl = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle($jbl, { domain: 'jb.com.au', name: 'JB', retailer_name_selectors: [] } as any, [], resJbl);
    expect(resJbl.name).toBe('JBL Boombox 4');
  });

  it('should match the exact element in multi-element selectors, ignore script/style, and not split sup/sub', async () => {
    const htmlMulti = `<html><body>
      <h1 class="pdp-title">Cart Limit</h1>
      <h1 class="pdp-title"><span>Apple<sup>®</sup></span><span>AirPods Pro<script>window.x=1;</script></span></h1>
    </body></html>`;
    const $multi = cheerio.load(htmlMulti);
    const resMulti = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle($multi, { domain: 'example.com', name: 'Example', name_selectors: ['.pdp-title'], retailer_name_selectors: [] } as any, [], resMulti);
    expect(resMulti.name).toBe('Apple® AirPods Pro');
  });

  it('should preserve multi-pack sizes and fall back to next candidate when first cleans to generic', async () => {
    const htmlPack = `<html><head><title>Coca-Cola | 6x375ml | Woolworths</title></head><body></body></html>`;
    const $pack = cheerio.load(htmlPack);
    const resPack = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle($pack, { domain: 'woolworths.com.au', name: 'Woolworths', retailer_name_selectors: [] } as any, [], resPack);
    expect(resPack.name).toBe('Coca-Cola | 6x375ml');

    const htmlFallback = `<html><head>
      <meta property="og:title" content="Overview | MyStore">
      <title>Actual Product Name | MyStore</title>
    </head><body></body></html>`;
    const $fallback = cheerio.load(htmlFallback);
    const resFallback = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    await extractProductTitle($fallback, { domain: 'mystore.com', name: 'MyStore', retailer_name_selectors: [] } as any, [], resFallback);
    expect(resFallback.name).toBe('Actual Product Name');

    const htmlHyphenDomain = `<html><head><title>Dyson V15 Detect - Buy Online at harveynorman.com.au</title></head><body></body></html>`;
    const $hyphenDomain = cheerio.load(htmlHyphenDomain);
    const resHyphenDomain = { nameCandidates: [] } as unknown as ScrapedProductWithVoting;
    resHyphenDomain.retailerName = 'Harvey Norman';
    await extractProductTitle($hyphenDomain, { domain: 'harveynorman.com.au', name: 'Harvey Norman', retailer_name_selectors: [] } as any, [], resHyphenDomain);
    expect(resHyphenDomain.name).toBe('Dyson V15 Detect');
  });
});
