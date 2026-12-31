import { describe, it, expect, vi } from 'vitest';
import * as cheerio from 'cheerio';

const { DEFAULT_SELECTORS } = vi.hoisted(() => ({
  DEFAULT_SELECTORS: { price: ['[itemprop="price"]', '[data-price]', '.price', '.product-price', '[class*="price" i]'] },
}));

vi.mock('../../src/utils/cache', () => ({
  configCache: { getConfig: vi.fn().mockResolvedValue(null) },
  regionalMappingCache: { getLookupDomain: vi.fn().mockResolvedValue('example.com') },
  settingsCache: {
    get: async () => null,
    getSystemSettings: async () => ({}),
    getGlobalAISettings: async () => ({}),
    getAISettings: async () => ({}),
    getPriceSelectors: async () => DEFAULT_SELECTORS.price,
    getDealPriceSelectors: async () => [],
    getMemberPriceSelectors: async () => [],
    getPreOrderPriceSelectors: async () => [],
    getOriginalPriceSelectors: async () => ['.old-price', '[class*="original" i]'],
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
import { runConsensusPhase } from '../../src/services/scraper/orchestration/consensus';
import { evaluateCachedHtml, evaluateSingleSelectorServerSide } from '../../src/services/scraper/diagnostics/selector-diagnostics';
import type { RetailerConfig } from '../../src/models';
import type { ScrapedProductWithVoting } from '../../src/types/scraper';

/** Saved from a reduced product on bonprix.ch, shortened. */
const priceBox = `<span class="price chf price-reduction price-reduction-container" content="9.95"><span class="first-row"><span class='price-tag'><span class="currency" content="CHF">CHF</span><span class="integer-place">9</span><span class="decimal-place">95</span></span><span class="percent-value">-60%</span></span></span>
  <span class="clearfix price former-price chf"><span class="currency">CHF</span><span class="integer-place">24,</span><span class="decimal-place">95</span></span>`;
const colour = `<span class='product-price-info'><span class='product-price former-price'>CHF&nbsp;24.95</span><span class='product-price price-reduction '>CHF&nbsp;9.95</span><span class='price-sale-info'>-60%</span></span>`;
const reducedPage = `<main itemscope itemtype="https://schema.org/Product"><h1>Belt</h1><div class="product-offer">${priceBox}</div>${colour}
  <span itemprop="offers" itemscope itemtype="https://schema.org/Offer"><meta itemprop="priceCurrency" content="CHF" /><span itemprop="price">9.95</span></span>
  <div class="price-replace-list hidden">${`<div class='price-replace'>${priceBox}</div>`.repeat(7)}</div></main>`;

function candidatesOf(html: string, config?: Partial<RetailerConfig>) {
  return extractAllPriceCandidates(cheerio.load(html), html, config as RetailerConfig | undefined, 'CHF', 'de-CH', []);
}

async function genericPrices(html: string): Promise<number[]> {
  const candidates = await candidatesOf(html);
  return [...new Set(candidates.filter(c => c.method === 'generic-css').map(c => c.price))].sort((a, b) => a - b);
}

describe('a reduced product', () => {
  it('has no former price among the default candidates', async () => {
    expect(await genericPrices(reducedPage)).not.toContain(24.95);
  });

  it.each([undefined, 24.95, 19.95, 9.95, 995])('settles on the current price with an anchor of %s', async anchorPrice => {
    const result: ScrapedProductWithVoting = {
      name: null, price: null, imageUrl: null, url: '', stockStatus: 'in_stock', aiStatus: null,
      priceCandidates: await candidatesOf(reducedPage), needsReview: false,
    };
    await runConsensusPhase({
      url: '', html: reducedPage, finalSkipAiExtraction: true, anchorPrice, preferredMethod: 'generic-css', extractionSteps: [],
    }, result);
    expect(result.price).toEqual({ price: 9.95, currency: 'CHF' });
  });
});

describe('default price selectors', () => {
  const now = '<b class="price">CHF 9.95</b>';

  it.each([
    ['class former', '<b class="price former">CHF 24.95</b>'],
    ['class old', '<b class="price"><i class="old">CHF 24.95</i></b>'],
    ['price--old', '<b class="price price--old">CHF 24.95</b>'],
    ['camel case', '<b class="price priceWas">CHF 24.95</b>'],
    ['one word', '<b class="price oldprice">CHF 24.95</b>'],
    ['an ancestor', '<div class="was-price"><b class="price">CHF 24.95</b></div>'],
    ['s', '<s class="price">CHF 24.95</s>'],
    ['del around it', '<del><b class="price">CHF 24.95</b></del>'],
    ['strike inside it', '<b class="price"><strike>CHF 24.95</strike></b>'],
    ['a utility class', '<b class="price line-through">CHF 24.95</b>'],
    ['an inline style', '<b class="price" style="text-decoration: line-through">CHF 24.95</b>'],
    ['a test id', '<b class="price" data-testid="strikethrough-price">CHF 24.95</b>'],
    ['an attribute selector', '<del data-price="24.95">CHF 24.95</del>'],
  ])('leave out a price marked by %s', async (_, former) => {
    expect(await genericPrices(`${former}${now}`)).toEqual([9.95]);
  });

  it.each([
    ['both prices in one element', '<p class="price"><del>CHF 24.95</del> <ins>CHF 9.95</ins></p>'],
    ['a discount between them', '<p class="price"><s>CHF 24.95</s> -60% <b>CHF 9.95</b></p>'],
    ['a box named after the old price', '<p class="old-price-box"><s>CHF 24.95</s> <b>CHF 9.95</b></p>'],
  ])('read the current price from %s', async (_, html) => {
    expect(await genericPrices(html)).toEqual([9.95]);
  });

  it.each([
    'threshold', 'gold', 'bold', 'wash', 'price-bold', 'gold-price', 'wash-price', 'price-threshold', 'household-prices',
    'was-validated', 'strikeout-game', 'has-old-price', 'was-now-price', 'hover:line-through', '[&_s]:line-through', 'originals',
  ])('keep a price inside class "%s"', async name => {
    expect(await genericPrices(`<div class="${name}"><b class="price">CHF 24.95</b></div>${now}`)).toEqual([9.95, 24.95]);
  });

  it('keep a price in a whole layout with such a name', async () => {
    const text = 'A long description of this product. '.repeat(5);
    expect(await genericPrices(`<div class="old">${text}<b class="price">CHF 24.95</b></div>${now}`)).toEqual([9.95, 24.95]);
  });

  it('give what they gave before when every price is marked', async () => {
    expect(await genericPrices('<b class="price former">CHF 24.95</b>')).toEqual([24.95]);
  });

  it('do not take a bare discount for a price', async () => {
    expect(await genericPrices(`<i class="price-sale-info">-60%</i>${now}`)).toEqual([9.95]);
  });

  it('do not take a discount for a price when the former price beside it is left out', async () => {
    expect(await genericPrices(`<p class="price"><s>CHF 24.95</s> -60%</p>${now}`)).toEqual([9.95]);
  });
});

describe('selectors somebody wrote', () => {
  it('read a former price for a retailer', async () => {
    const candidates = await candidatesOf(reducedPage, { price_selectors: ['.former-price'] });
    expect([...new Set(candidates.filter(c => c.method === 'custom-css').map(c => c.price))]).toEqual([24.95]);
  });

  it('read a former price from the default list', async () => {
    DEFAULT_SELECTORS.price.push('.product-offer .former-price');
    try {
      expect(await genericPrices(reducedPage)).toContain(24.95);
    } finally {
      DEFAULT_SELECTORS.price.pop();
    }
  });

  it('still find the original price', async () => {
    const candidates = await candidatesOf('<b class="price old-price">CHF 24.95</b><b class="price">CHF 9.95</b>');
    expect(candidates.map(c => [c.method, c.price])).toContainEqual(['original-price', 24.95]);
  });
});

describe('the Scrape Inspector', () => {
  const url = 'https://example.com/p';
  const priceEntry = async (html: string, selector: string) => {
    const { selectorDiagnostics } = await evaluateCachedHtml({ html, url, storedConfig: null });
    return selectorDiagnostics.find(e => e.category === 'price' && e.selector === selector);
  };

  it('shows what the scraper used', async () => {
    expect((await priceEntry(reducedPage, '.product-price'))?.parsedValues).toEqual(['CHF 9.95']);
  });

  it('says why a match was left out', async () => {
    const entry = await priceEntry('<s class="product-price">CHF 24.95</s><b itemprop="price">CHF 9.95</b>', '.product-price');
    expect(entry).toMatchObject({ status: 'parse_failed', reason: expect.stringContaining('former price') });
  });

  it('shows a former price that was used because there is no other', async () => {
    expect((await priceEntry('<s class="product-price">CHF 24.95</s>', '.product-price'))?.parsedValues).toEqual(['CHF 24.95']);
  });

  it('tries a selector as written', async () => {
    const { matches } = await evaluateSingleSelectorServerSide({ html: reducedPage, url, selector: '.product-offer .former-price' });
    expect(matches.map(m => m.parsedPrice?.price)).toEqual([24.95]);
  });
});
