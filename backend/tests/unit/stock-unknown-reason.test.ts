import { describe, it, expect } from 'vitest';
import * as cheerio from 'cheerio';
import { extractStock } from '../../src/services/scraper/extractors/stock';
import { CANONICAL_SELECTOR_ARRAYS } from '../../src/utils/system/cache/SettingsCache';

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

describe('unknownReason beside a store or pickup notice (issues #261, #391)', () => {
  const canonical = {
    pre: CANONICAL_SELECTOR_ARRAYS.generic_pre_order_phrases,
    oos: CANONICAL_SELECTOR_ARRAYS.generic_out_of_stock_phrases,
    is: CANONICAL_SELECTOR_ARRAYS.generic_in_stock_phrases,
    fulfillmentNegation: [
      ...CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases,
      'retrait magasin indisponible',
    ],
  };
  const run = async (body: string, stockSelectors?: string[]) => {
    const html = `<html><body>${body}</body></html>`;
    const steps: string[] = [];
    const result = await extractStock(
      cheerio.load(html),
      stockSelectors ? { stock_selectors: stockSelectors } : undefined,
      canonical,
      steps,
      CANONICAL_SELECTOR_ARRAYS.generic_stock_selectors,
      html
    );
    return { ...result, steps: steps.join('\n') };
  };

  it.each([
    ['in prose', '<main><p>Not available in store</p></main>', undefined],
    ['in a stock element', '<main><div class="availability">Not available for pickup</div></main>', undefined],
    ['in a stock element outside the product area', '<main><h1>Widget</h1></main><div class="availability">Out of stock in store</div>', undefined],
    ["in the retailer's own stock selector", '<main><p class="lager">Not available in store</p></main>', ['.lager']],
    ['with a phrase an admin added', '<main><p>Retrait magasin indisponible</p></main>', undefined],
  ])('does not claim the page has no stock information: %s', async (_label, body, selectors) => {
    const result = await run(body, selectors);
    expect(result.status).toBe('unknown');
    expect(result.unknownReason).toBe('stock_unrecognised');
    expect(result.steps).toMatch(/Unrecognised value: "[^"]*(available|out of stock|indisponible)/i);
  });

  it.each([
    ['active buy button', '<button>Add to cart</button>', 'in_stock'],
    ['dead buy button', '<button disabled>Add to cart</button>', 'out_of_stock'],
  ])('gives no reason once a button settles it: %s', async (_label, button, status) => {
    const result = await run(`<main><p>Not available in store</p>${button}</main>`);
    expect(result.status).toBe(status);
    expect(result.unknownReason).toBeUndefined();
  });
});
