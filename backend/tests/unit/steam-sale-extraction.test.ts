import { describe, it, expect, vi } from 'vitest';
import * as cheerio from 'cheerio';

/**
 * Discounted Steam products extracted as unpriced pre-orders (issue #291).
 *
 * Three defects stacked up, and each one hid the next:
 *
 * 1. `[aria-hidden="true"]` was a noise container, so the denoiser deleted the
 *    visible sale price. aria-hidden means "hide from assistive technology",
 *    not "invisible" -- Steam sets it on the price block precisely because the
 *    `.discount_aria_label` span beside it is the screen-reader equivalent.
 *
 * 2. `'release date'` was a pre-order phrase. It is a label printed on every
 *    released product, and the phrase scan returns before the add-to-cart
 *    check, so every Steam page came back `pre_order`.
 *
 * 3. With the price block restored, the standard-price pass reached the
 *    `.discount_prices` wrapper, whose text concatenates both children into
 *    "CHF 27.99CHF 16.79" and parses to the struck-through price. That gave the
 *    pre-discount figure two votes to the sale price's one, so fixing (1) alone
 *    turned "no price" into "wrong price".
 *
 * The markup below is Steam's, copied from a live discounted page.
 */

vi.mock('../../src/utils/cache', async () => {
  const { CANONICAL_SELECTOR_ARRAYS } = await import('../../src/utils/system/cache/SettingsCache');
  const A = CANONICAL_SELECTOR_ARRAYS;
  return {
    settingsCache: {
      getAISettings: async () => ({ jsonld_price_key: 'price' }),
      getDealPriceSelectors: async () => A.generic_deal_price_selectors,
      getMemberPriceSelectors: async () => A.generic_member_price_selectors,
      getPreOrderPriceSelectors: async () => A.generic_pre_order_price_selectors,
      getOriginalPriceSelectors: async () => A.generic_original_price_selectors,
      getPriceSelectors: async () => A.generic_price_selectors,
      getGenericStockSelectors: async () => A.generic_stock_selectors,
    },
  };
});

vi.mock('../../src/utils/i18n/currency/cache', () => ({
  currencyCache: {
    getGlobalCurrenciesSync: () => [
      { locale: 'de_CH', iso: 'CHF', symbol: 'CHF' },
      { locale: 'en_US', iso: 'USD', symbol: '$' },
    ],
  },
}));

/** Steam's discount block, verbatim in structure. */
const DISCOUNT_BLOCK = `
  <div class="discount_block game_purchase_discount" data-price-final="1679" data-bundlediscount="0" data-discount="40">
    <div class="discount_pct" aria-hidden="true" data-tooltip-text="Limited-time discount off the regular price">-40%</div>
    <div class="discount_prices" aria-hidden="true">
      <div class="discount_original_price">CHF 27.99</div>
      <div class="discount_final_price">CHF 16.79</div>
    </div>
    <span class="discount_aria_label">40% off. CHF 27.99 normally, discounted to CHF 16.79</span>
  </div>
`;

/** The sidebar every Steam app page carries, released or not. */
const RELEASE_DATE_SIDEBAR = `
  <div class="glance_ctn_responsive_left">
    <div class="release_date"><div class="subtitle column">Release Date:</div><div class="date">26 Sep, 2023</div></div>
  </div>
`;

/** A discounted DLC: no `.game_purchase_price` anywhere on the page. */
const DLC_ON_SALE = `
  <html><body>
    ${RELEASE_DATE_SIDEBAR}
    <div class="game_area_purchase_game_wrapper">
      <div class="game_area_purchase_game" role="region">
        <h2 class="title">Buy Phantom Liberty</h2>
        <p class="game_purchase_discount_countdown">SPECIAL PROMOTION! Offer ends 10 December</p>
        <div class="game_purchase_action">
          <div class="game_purchase_action_bg">
            ${DISCOUNT_BLOCK}
            <div class="btn_addtocart"><a role="button" class="btn_green_steamui btn_medium"><span>Add to Cart</span></a></div>
          </div>
        </div>
      </div>
    </div>
  </body></html>
`;

const PHRASES = async () => {
  const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');
  return {
    pre: A.generic_pre_order_phrases,
    oos: A.generic_out_of_stock_phrases,
    is: A.generic_in_stock_phrases,
  };
};

describe('issue #291: the denoiser must not prune aria-hidden content', () => {
  it('keeps a visible price block that is hidden only from assistive technology', async () => {
    const { denoiseDomForExtraction } = await import('../../src/services/scraper/extractors/dom-denoiser');
    const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');

    const $ = cheerio.load(DLC_ON_SALE);
    expect($('.discount_final_price').length).toBe(1);

    denoiseDomForExtraction($, undefined, A.generic_price_selectors, []);

    expect($('.discount_final_price').length).toBe(1);
    expect($('.discount_final_price').text().trim()).toBe('CHF 16.79');
    expect($('.discount_original_price').text().trim()).toBe('CHF 27.99');
  });

  it('still prunes content that is genuinely invisible', async () => {
    const { denoiseDomForExtraction } = await import('../../src/services/scraper/extractors/dom-denoiser');
    const $ = cheerio.load(`
      <html><body>
        <div class="price">CHF 10.00</div>
        <div hidden><div class="price">CHF 99.00</div></div>
        <div class="d-none"><div class="price">CHF 98.00</div></div>
      </body></html>
    `);
    denoiseDomForExtraction($, undefined, [], []);
    const texts = $('.price').map((_, el) => $(el).text().trim()).get();
    expect(texts).toEqual(['CHF 10.00']);
  });

  it('still prunes carousels, which are the other common use of aria-hidden (#236)', async () => {
    const { denoiseDomForExtraction } = await import('../../src/services/scraper/extractors/dom-denoiser');
    const $ = cheerio.load(`
      <html><body>
        <div class="product-main"><div class="price">CHF 10.00</div></div>
        <div class="recommendations-carousel" aria-hidden="true">
          <div class="price">CHF 3.00</div>
        </div>
      </body></html>
    `);
    denoiseDomForExtraction($, undefined, ['.price'], []);
    const texts = $('.price').map((_, el) => $(el).text().trim()).get();
    expect(texts).toEqual(['CHF 10.00']);
  });
});

describe('issue #291: a release date is not a pre-order', () => {
  it('reports a released, discounted, buyable product as in stock', async () => {
    const { extractStock } = await import('../../src/services/scraper/extractors/stock');
    const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');

    const $ = cheerio.load(DLC_ON_SALE);
    const result = await extractStock($, undefined, await PHRASES(), [], A.generic_stock_selectors, DLC_ON_SALE);

    expect(result.status).toBe('in_stock');
  });

  it('does not carry "release date" in the pre-order phrase list', async () => {
    const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');
    expect(A.generic_pre_order_phrases.map(p => p.toLowerCase())).not.toContain('release date');
  });

  it('still detects a genuine pre-order', async () => {
    const { extractStock } = await import('../../src/services/scraper/extractors/stock');
    const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');

    const html = `
      <html><body>
        <div class="release_date"><div class="subtitle">Release Date:</div><div class="date">1 Mar, 2027</div></div>
        <div class="game_area_purchase_game">
          <h2 class="title">Pre-Purchase Something</h2>
          <div class="game_purchase_price price">CHF 59.99</div>
          <div class="btn_addtocart"><a role="button"><span>Pre-order</span></a></div>
        </div>
      </body></html>
    `;
    const $ = cheerio.load(html);
    const result = await extractStock($, undefined, await PHRASES(), [], A.generic_stock_selectors, html);

    expect(result.status).toBe('pre_order');
  });
});

describe('issue #291: the sale price wins, not the struck-through one', () => {
  it('resolves a discounted DLC to the price a shopper pays', async () => {
    const { denoiseDomForExtraction } = await import('../../src/services/scraper/extractors/dom-denoiser');
    const { extractAllPriceCandidates } = await import('../../src/services/scraper/prices');
    const { findPriceConsensus } = await import('../../src/services/scraper/arbitrators/consensus');
    const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');

    const $ = cheerio.load(DLC_ON_SALE);
    denoiseDomForExtraction($, undefined, A.generic_price_selectors, []);

    const candidates = await extractAllPriceCandidates($, DLC_ON_SALE, undefined, 'CHF', 'de-CH', []);
    expect(candidates.length).toBeGreaterThan(0);

    const consensus = findPriceConsensus(candidates);
    expect(consensus.price?.price).toBe(16.79);
    expect(consensus.price?.currency).toBe('CHF');
  });

  it('classifies the struck-through figure as an original price, never the standard one', async () => {
    const { denoiseDomForExtraction } = await import('../../src/services/scraper/extractors/dom-denoiser');
    const { extractAllPriceCandidates } = await import('../../src/services/scraper/prices');
    const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');

    const $ = cheerio.load(DLC_ON_SALE);
    denoiseDomForExtraction($, undefined, A.generic_price_selectors, []);
    const candidates = await extractAllPriceCandidates($, DLC_ON_SALE, undefined, 'CHF', 'de-CH', []);

    expect(candidates.filter(c => c.method === 'original-price').map(c => c.price)).toContain(27.99);
    expect(candidates.filter(c => c.method === 'deal-price').map(c => c.price)).toContain(16.79);
  });

  it('carries Steam\'s discount class in the canonical deal-price selectors', async () => {
    const { CANONICAL_SELECTOR_ARRAYS: A } = await import('../../src/utils/system/cache/SettingsCache');
    expect(A.generic_deal_price_selectors).toContain('.discount_final_price');
  });
});
