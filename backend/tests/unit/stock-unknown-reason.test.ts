import { describe, it, expect } from 'vitest';
import * as cheerio from 'cheerio';
import { extractStock } from '../../src/services/scraper/extractors/stock';

/** Why extraction left the stock status unknown (issue #391). */
const phrases = { pre: ['pre-order'], oos: ['sold out'], is: ['in stock'] };

function extract(body: string, stockSelectors?: string[], globalSelectors: string[] = ['.availability']) {
  const html = `<html><body><main><h1>Widget</h1>${body}</main></body></html>`;
  const steps: string[] = [];
  return extractStock(
    cheerio.load(html),
    stockSelectors ? { stock_selectors: stockSelectors } : undefined,
    phrases,
    steps,
    globalSelectors,
    html
  ).then(result => ({ ...result, steps }));
}

const jsonLd = (availability: string) =>
  `<script type="application/ld+json">${JSON.stringify({
    '@type': 'Product',
    offers: { '@type': 'Offer', price: '10', availability },
  })}</script>`;

describe('extractStock unknownReason', () => {
  it('reports that nothing was found', async () => {
    const result = await extract('<p>A fine widget.</p>');
    expect(result.status).toBe('unknown');
    expect(result.unknownReason).toBe('stock_not_found');
  });

  it('reports unrecognised microdata', async () => {
    const result = await extract('<link itemprop="availability" href="https://schema.org/Mystery">');
    expect(result.status).toBe('unknown');
    expect(result.unknownReason).toBe('stock_unrecognised');
  });

  it('reports unrecognised JSON-LD and logs the value', async () => {
    const result = await extract(jsonLd('https://schema.org/Mystery'));
    expect(result.status).toBe('unknown');
    expect(result.unknownReason).toBe('stock_unrecognised');
    expect(result.steps.join('\n')).toContain('Unrecognised value: "https://schema.org/Mystery"');
  });

  it("reports text the retailer's own selector matched but no phrase covers", async () => {
    const result = await extract('<div class="lager">Auf Lager</div>', ['.lager']);
    expect(result.unknownReason).toBe('stock_unrecognised');
    // Still not a candidate: #167 keeps these out of the debug list.
    expect(result.candidates).toEqual([]);
  });

  it('does not take a loose global selector match for a stock signal', async () => {
    const result = await extract('<a class="availability">Check store availability</a>');
    expect(result.unknownReason).toBe('stock_not_found');
  });

  it('gives no reason when the status resolved, even beside an unrecognised value', async () => {
    const result = await extract(jsonLd('https://schema.org/Mystery') + jsonLd('https://schema.org/InStock'));
    expect(result.status).toBe('in_stock');
    expect(result.unknownReason).toBeUndefined();
  });
});
