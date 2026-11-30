import { describe, it, expect, vi } from 'vitest';
import * as cheerio from 'cheerio';
import type { RetailerConfig } from '../../src/models';

/**
 * 'coming soon' belonged to one phrase list, not two (issue #316).
 *
 * It describes a release, not an absence of stock, and it already sits in
 * `generic_pre_order_phrases` -- which every path consults first, so carrying
 * it in both lists was harmless in the default configuration.
 *
 * The hazard was retailer overrides. `checkCustomStockSelectors` falls back to
 * the globals *per list*, independently:
 *
 *   const prePhrases = domainConfig.pre_order_phrases?.length
 *     ? domainConfig.pre_order_phrases : phrases?.pre;
 *   const oosPhrases = domainConfig.out_of_stock_phrases?.length
 *     ? domainConfig.out_of_stock_phrases : phrases?.oos;
 *
 * A retailer that narrowed its own pre-order phrases therefore had its list
 * consulted and missed, then the *global* out-of-stock list consulted and hit,
 * yielding `out_of_stock` at 0.95 -- outranking the `pre_order` candidates the
 * global selectors produced at 0.85. Out-of-stock nullifies the extracted
 * price, so the shop lost both the price point and the pre-order state.
 */

vi.mock('../../src/utils/cache', async () => {
  const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');
  return {
    settingsCache: {
      getGenericStockSelectors: async () => A.generic_stock_selectors,
    },
  };
});

const phrases = async () => {
  const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');
  return {
    pre: A.generic_pre_order_phrases,
    oos: A.generic_out_of_stock_phrases,
    is: A.generic_in_stock_phrases,
  };
};

const stockOf = async (html: string, domainConfig?: Partial<RetailerConfig>) => {
  const { extractStock } = await import('../../src/services/scraper/extractors/stock');
  const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');
  const $ = cheerio.load(html);
  return extractStock($, domainConfig, await phrases(), [], A.generic_stock_selectors, html);
};

describe('issue #316: "coming soon" is a pre-order signal only', () => {
  it('is absent from the out-of-stock phrases', async () => {
    const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');
    expect(A.generic_out_of_stock_phrases.map(p => p.trim().toLowerCase())).not.toContain('coming soon');
  });

  it('is still a pre-order phrase', async () => {
    const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');
    expect(A.generic_pre_order_phrases.map(p => p.trim().toLowerCase())).toContain('coming soon');
  });

  it('survives a retailer narrowing its own pre-order phrases', async () => {
    // The reported failure. The retailer's pre-order list misses, and before the
    // fix the global out-of-stock list then matched at higher confidence.
    const html = `
      <html><body><main>
        <h1>Unreleased Game</h1>
        <div class="availability">Coming soon</div>
      </main></body></html>
    `;
    const result = await stockOf(html, {
      stock_selectors: ['.availability'],
      pre_order_phrases: ['pre-order'],
    } as Partial<RetailerConfig>);

    expect(result.status).toBe('pre_order');
    expect(result.candidates.map(c => c.value)).not.toContain('out_of_stock');
  });

  it('reads a plain "coming soon" page as a pre-order', async () => {
    const html = `<html><body><main><h1>Game</h1><div>Coming soon</div></main></body></html>`;
    expect((await stockOf(html)).status).toBe('pre_order');
  });
});

describe('issue #316: the genuine out-of-stock phrases still work', () => {
  it.each([
    ['Sold Out', 'out_of_stock'],
    ['Out of stock', 'out_of_stock'],
    ['Currently unavailable', 'out_of_stock'],
    ['Discontinued', 'out_of_stock'],
    ['Notify me when available', 'out_of_stock'],
  ])('reads %s as %s', async (text, expected) => {
    const html = `<html><body><main><h1>Thing</h1><div>${text}</div></main></body></html>`;
    expect((await stockOf(html)).status).toBe(expected);
  });

  it('still reads an add-to-cart page as in stock', async () => {
    const html = `<html><body><main><h1>Thing</h1><button>Add to Cart</button></main></body></html>`;
    expect((await stockOf(html)).status).toBe('in_stock');
  });

  it('keeps a retailer out-of-stock override working', async () => {
    const html = `<html><body><main><div class="availability">Ausverkauft</div></main></body></html>`;
    const result = await stockOf(html, {
      stock_selectors: ['.availability'],
      out_of_stock_phrases: ['ausverkauft'],
    } as Partial<RetailerConfig>);
    expect(result.status).toBe('out_of_stock');
  });
});
