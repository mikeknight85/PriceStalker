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
});
