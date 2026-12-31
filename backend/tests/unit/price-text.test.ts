import { describe, it, expect, vi } from 'vitest';
import * as cheerio from 'cheerio';

const GENERIC_PRICE_SELECTORS = ['[itemprop="price"]', '.price', '.product-price', '[class*="price" i]'];

vi.mock('../../src/utils/cache', () => ({
  configCache: { getConfig: vi.fn().mockResolvedValue(null) },
  regionalMappingCache: { getLookupDomain: vi.fn().mockResolvedValue('example.com') },
  settingsCache: {
    getAISettings: async () => ({}),
    getPriceSelectors: async () => GENERIC_PRICE_SELECTORS,
    getDealPriceSelectors: async () => ['.deal-price'],
    getMemberPriceSelectors: async () => ['.member-price'],
    getPreOrderPriceSelectors: async () => ['.preorder-price'],
    getOriginalPriceSelectors: async () => ['.was-price'],
    getNameSelectors: async () => ['h1'],
    getRetailerNameSelectors: async () => [],
    getImageSelectors: async () => [],
    getGenericStockSelectors: async () => [],
    getGenericExclusionSelectors: async () => [],
    getGenericInStockPhrases: async () => [],
    getGenericOutOfStockPhrases: async () => [],
    getGenericPreOrderPhrases: async () => [],
    getGenericFulfillmentNegationPhrases: async () => [],
  },
}));
vi.mock('../../src/utils/i18n/currency/cache', () => ({
  currencyCache: { getGlobalCurrenciesSync: () => [{ locale: 'de_CH', iso: 'CHF', symbol: 'CHF' }] },
}));
vi.mock('../../src/services/scraper/context', () => ({
  resolveScrapeContext: vi.fn().mockResolvedValue({ currency: 'CHF', locale: 'de-CH' }),
}));

import { extractAllPriceCandidates } from '../../src/services/scraper/prices';
import { readPriceText } from '../../src/services/scraper/extractors/price-text';
import { extractMicrodataPriceCandidates } from '../../src/services/scraper/extractors/microdata-utils';
import { extractDomVariants } from '../../src/services/scraper/extractors/variants/dom';
import { evaluateSingleSelectorServerSide } from '../../src/services/scraper/diagnostics/selector-diagnostics';
import { evaluateSelector } from '../../src/services/scraper/core/engine';
import { runConsensusPhase } from '../../src/services/scraper/orchestration/consensus';
import { extractPriceElements } from '../../src/services/ai/html/elements';
import { parsePrice } from '../../src/utils/scraping/priceParser';
import type { RetailerConfig } from '../../src/models';
import type { ScrapedProductWithVoting } from '../../src/types/scraper';

/** Saved from bonprix.ch, shortened: no JSON-LD price, one Offer per size, the visible price per size. */
const visiblePrice = `<span class="price chf" content="20.95"><span class='price-tag'><span class="currency" content="CHF">CHF</span><span class="integer-place">20</span><span class="decimal-place">95</span></span></span>`;
const offer = `<span itemprop="offers" itemscope itemtype="https://schema.org/Offer"><meta itemprop="priceCurrency" content="CHF" /><span itemprop="price">20.95</span></span>`;
const productPage = `<main itemscope itemtype="https://schema.org/Product"><h1>Basic T-Shirt</h1>
  <div class="product-offer">${visiblePrice}</div>${offer.repeat(2)}
  <div class="price-replace-list hidden">${`<div class="price-replace">${visiblePrice}</div>`.repeat(7)}</div></main>`;

const split = '<span class="cur">CHF</span><span class="integer-place">20</span><span class="decimal-place">95</span>';

function candidatesOf(html: string, config?: Partial<RetailerConfig>) {
  return extractAllPriceCandidates(cheerio.load(html), html, config as RetailerConfig | undefined, 'CHF', 'de-CH', []);
}

function priceOf(html: string, locale = 'de-CH'): number | undefined {
  const $ = cheerio.load(html);
  return parsePrice(readPriceText($, $('body').children()[0]), 'CHF', locale)?.price;
}

describe('a page whose price has separate whole and decimal elements', () => {
  it('gives every candidate the decimal point', async () => {
    const candidates = await candidatesOf(productPage);
    expect(candidates.some(c => c.method === 'generic-css' && c.selector === '.price')).toBe(true);
    expect([...new Set(candidates.map(c => c.price))]).toEqual([20.95]);
  });

  // The anchor and the saved method are what a product tracked at 2095 has stored.
  it.each([undefined, 20.95, 209, 2095])('settles on the right price with an anchor of %s', async anchorPrice => {
    const result: ScrapedProductWithVoting = {
      name: null, price: null, imageUrl: null, url: '', stockStatus: 'in_stock', aiStatus: null,
      priceCandidates: await candidatesOf(productPage), needsReview: false,
    };
    await runConsensusPhase({
      url: '', html: productPage, finalSkipAiExtraction: true, anchorPrice, preferredMethod: 'generic-css', extractionSteps: [],
    }, result);
    expect(result.price).toEqual({ price: 20.95, currency: 'CHF' });
    expect(result.needsReview).toBe(false);
  });
});

describe('every path that reads a price from text', () => {
  it.each([
    ['price_selectors', 'custom-css'],
    ['deal_price_selectors', 'deal-price'],
    ['member_price_selectors', 'member-price'],
    ['original_price_selectors', 'original-price'],
    ['pre_order_price_selectors', 'pre-order-price'],
  ])('retailer %s', async (field, method) => {
    const candidates = await candidatesOf(`<p id="x">${split}</p>`, { [field]: ['#x', "xpath://p[@id='x']"] });
    expect(candidates.filter(c => c.method === method).map(c => c.price)).toEqual([20.95, 20.95]);
  });

  it.each(['deal-price', 'member-price', 'was-price', 'preorder-price'])('default selector .%s', async name => {
    const candidates = await candidatesOf(`<p class="${name}">${split}</p>`);
    expect([...new Set(candidates.map(c => c.price))]).toEqual([20.95]);
  });

  it('microdata without a content attribute', () => {
    const $ = cheerio.load(`<div itemscope itemtype="https://schema.org/Offer"><p itemprop="price">${split}</p></div>`);
    expect(extractMicrodataPriceCandidates($, 'CHF', 'de-CH').map(c => c.price)).toEqual([20.95]);
  });

  it('variant buttons', () => {
    const $ = cheerio.load(`<button class="size"><b>M</b><i class="cost">${split}</i></button>`);
    const variants = extractDomVariants($, { mode: 'dom', elementSelector: '.size', labelSelector: 'b', priceSelector: '.cost' }, 'CHF', 'de-CH');
    expect(variants.map(v => v.price)).toEqual([20.95]);
  });

  it('the Scrape Inspector', async () => {
    const { matches } = await evaluateSingleSelectorServerSide({ html: productPage, url: 'https://example.com/p', selector: '.product-offer .price' });
    expect(matches).toEqual([{ value: 'CHF20.95', status: null, parsedPrice: { price: 20.95, currency: 'CHF' } }]);
  });

  it('the price elements sent to an AI provider', () => {
    const [line] = extractPriceElements(cheerio.load(`<div>${visiblePrice}</div>`), ['.price']);
    expect(line).toContain('CHF20.95');
    expect(line).not.toContain('2095');
  });

  it('leaves other selectors, explicit attributes and modifiers alone', () => {
    const $ = cheerio.load(visiblePrice);
    expect(evaluateSelector($, '', '.price')[0].value).toBe('CHF2095');
    expect(evaluateSelector($, '', '.currency::attr(content)', { asPrice: true })[0].value).toBe('CHF');
    expect(evaluateSelector($, '', '.price::contains(CHF2095)->in_stock', { asPrice: true })).toHaveLength(1);
  });
});

describe('readPriceText', () => {
  it.each([
    ['cents in a sup', '<p>CHF 20<sup>95</sup></p>', 20.95],
    ['cents in an unnamed span', '<p><span>CHF</span><span>20</span><span>95</span></p>', 20.95],
    ['round cents', '<p><span>20</span><span class="cents">00</span></p>', 20],
    ['one named decimal', '<p><span>20</span><span class="decimal">9</span></p>', 20.9],
    ['line breaks between named parts', '<p>\n<span>CHF</span>\n<span>20</span>\n<span class="price-cents">\n95\n</span>\n</p>', 20.95],
    ['the point inside the whole part', '<p><span>19,</span>\n<span class="decimal-place">95</span></p>', 19.95],
    ['the point inside the cents', '<p><span>19</span> <span class="fraction">.95</span></p>', 19.95],
    ['grouped thousands', "<p><span>1'299</span><span class='decimal-place'>95</span></p>", 1299.95],
    ['spaced thousands', '<p><span>1 299</span><sup>95</sup></p>', 1299.95],
    ['a discount after the price', '<p content="9.95"><span>CHF</span><span>9</span><span class="decimal-place">95</span><span>-60%</span></p>', 9.95],
    ['Amazon', '<p><span class="a-offscreen">$20.95</span><span aria-hidden="true"><span>$</span><span class="a-price-whole">20<span class="a-price-decimal">.</span></span><span class="a-price-fraction">95</span></span></p>', 20.95],
    ['a published price without named parts', '<p content="20.95"><b>CHF</b><u>20</u><u>95</u></p>', 20.95],
    ['a published price on a child', '<p><span data-price-amount="20.950000">CHF 2095</span></p>', 20.95],
    ['a published price after the old one', '<p content="9.95">CHF 24.95 CHF 995</p>', 9.95],
    ['itemprop price that the text words differently', '<p itemprop="price" content="1299.00">CHF 1299.–</p>', 1299],
  ])('reads %s', (_, html, price) => {
    expect(priceOf(html)).toBe(price);
  });

  it.each([
    ['CHF 2095', '<p>CHF 2095</p>', 2095],
    ['CHF2095 in one element', '<p><span>CHF</span><span>2095</span></p>', 2095],
    ['1 299', '<p>1 299</p>', 1299],
    ['styled thousands', '<p><b>1</b><span>299</span></p>', 1299],
    ['a published whole price', '<p content="2095">CHF 2095</p>', 2095],
    ['a published whole price with decimals', '<p content="2095.00">CHF 2095</p>', 2095],
    ['a price that already has decimals', '<p>CHF 20.95<sup>10</sup></p>', 20.95],
    ['numbers with a gap between them', '<p><span>20</span> <span>95</span></p>', 20],
    ['the digits of a counter', '<p><span>2</span><span>0</span><span>95</span></p>', 2095],
    ['a footnote', '<p>CHF 2095 <sup>1</sup></p>', 2095],
    ['a percentage', '<p>CHF 2095 <span class="percent">20</span></p>', 2095],
  ])('does not add decimals to %s', (_, html, price) => {
    expect(priceOf(html)).toBe(price);
  });

  it.each([
    ['an item number', '967701'],
    ['another number', '4.5'],
    ['a currency', 'CHF'],
    ['a date', '2026-12-31'],
    ['zero', '0.00'],
    ['a sentence', 'ab CHF 9.95'],
    ['cents that the text shows as a decimal', '2095'],
  ])('ignores a content attribute that is %s', (_, content) => {
    expect(priceOf(`<p content="${content}">CHF 20.95</p>`)).toBe(20.95);
  });
  it('ignores a zero price in itemprop', () => {
    expect(priceOf('<p itemprop="price" content="0.00">CHF 20.95</p>')).toBe(20.95);
  });

  it('keeps the currency of the text', () => {
    const $ = cheerio.load('<p content="20.95"><span>€</span><span>2095</span></p>');
    expect(readPriceText($, $('p')[0])).toBe('€20.95');
  });

  it('returns ordinary text as Cheerio does', () => {
    const $ = cheerio.load('<div>\n <b>Now</b> <i>$49.99</i><script>1</script> was $59.99 <!-- x --></div>');
    const text = $('div').clone();
    text.find('script').remove();
    expect(readPriceText($, $('div')[0])).toBe(text.text().trim());
  });
});
