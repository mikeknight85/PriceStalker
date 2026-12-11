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
});
