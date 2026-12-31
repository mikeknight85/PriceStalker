import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as cheerio from 'cheerio';
import {
  checkGenericStockPhrases,
  maskFulfillmentNegationPhrases,
} from '../../src/services/scraper/extractors/stock/generic';
import { extractStock } from '../../src/services/scraper/extractors/stock';
import { extractFulfillmentSignals } from '../../src/services/scraper/metadata/fulfillment';
import { CANONICAL_SELECTOR_ARRAYS } from '../../src/utils/system/cache/SettingsCache';
import type { RetailerConfig } from '../../src/models';
import type { ScrapedProductWithVoting } from '../../src/types/scraper';

describe('issue #261: maskFulfillmentNegationPhrases', () => {
  const basePhrases = CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases;

  it.each(basePhrases)('masks canonical phrase %j regardless of casing and extra whitespace', (phrase) => {
    const padded = `Status:   ${phrase.toUpperCase().replace(/\s+/g, '  \n  ')}   — ships today`;
    const masked = maskFulfillmentNegationPhrases(padded);
    expect(masked.toLowerCase()).not.toContain(phrase.toLowerCase());
    expect(masked.toLowerCase()).not.toContain('not available');
    expect(masked.toLowerCase()).not.toContain('unavailable');
    expect(masked.toLowerCase()).not.toContain('out of stock');
    expect(masked).toContain('ships today');
  });

  it('honors an explicit empty array without falling back to defaults', () => {
    const masked = maskFulfillmentNegationPhrases('Not available in store', []);
    expect(masked).toBe('Not available in store');
  });

  it('supports custom regional negation phrases including non-ASCII characters', () => {
    const maskedFr = maskFulfillmentNegationPhrases(
      'Retrait magasin indisponible — Livraison à domicile',
      ['retrait magasin indisponible']
    );
    expect(maskedFr.toLowerCase()).not.toContain('indisponible');
    expect(maskedFr).toContain('Livraison à domicile');

    const maskedDe = maskFulfillmentNegationPhrases(
      'Nicht im Markt verfügbar. Online bestellbar.',
      ['nicht im markt verfügbar']
    );
    expect(maskedDe.toLowerCase()).not.toContain('nicht im markt verfügbar');
    expect(maskedDe).toContain('Online bestellbar');

    const maskedEs = maskFulfillmentNegationPhrases(
      'No disponible en tienda. Envío a domicilio.',
      ['no disponible en tienda']
    );
    expect(maskedEs.toLowerCase()).not.toContain('no disponible');
    expect(maskedEs).toContain('Envío a domicilio');
  });

  it('escapes regex metacharacters safely in custom negation phrases', () => {
    const masked = maskFulfillmentNegationPhrases(
      'Click & collect (unavailable) and in-store [out]+',
      ['click & collect (unavailable)', 'in-store [out]+']
    );
    expect(masked.trim()).toBe('and');
  });

  it('does not corrupt surrounding words when masking', () => {
    const masked = maskFulfillmentNegationPhrases('This product is not available in store today.');
    expect(masked).toBe('This product is today.');
  });
});

describe('issue #261: realistic retailer HTML & stock precedence', () => {
  const defaultPhrases = {
    pre: CANONICAL_SELECTOR_ARRAYS.generic_pre_order_phrases,
    oos: CANONICAL_SELECTOR_ARRAYS.generic_out_of_stock_phrases,
    is: CANONICAL_SELECTOR_ARRAYS.generic_in_stock_phrases,
    fulfillmentNegation: CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases,
  };

  it('extracts Big W Market online-only marketplace item as in_stock with both fulfillment signals', async () => {
    const html = `
      <html>
        <head>
          <script>window.__NEXT_DATA__ = {"props":{"isHomeDeliveryOnly":true}};</script>
        </head>
        <body>
          <main class="product-detail">
            <h1>Breville Kettle</h1>
            <div class="badge">Big W Market</div>
            <div class="seller-info">Sold by PartnerTech</div>
            <div class="store-availability">Not available in store</div>
            <div class="pickup-note">Not available for pickup</div>
            <button type="button" class="btn-primary">Add to cart</button>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const stock = await extractStock($, undefined, defaultPhrases, [], CANONICAL_SELECTOR_ARRAYS.generic_stock_selectors, html);
    const signals = extractFulfillmentSignals($, 'https://www.bigw.com.au/product/breville-kettle/p/123');

    expect(stock.status).toBe('in_stock');
    expect(signals.isMarketplace).toBe(true);
    expect(signals.isOnlineOnly).toBe(true);
  });

  it('extracts Walmart Marketplace item with JSON-LD 3P seller and pickup negation as in_stock + marketplace', async () => {
    const html = `
      <html>
        <head>
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@type": "Product",
              "name": "Wireless Mouse",
              "offers": {
                "@type": "Offer",
                "price": "29.99",
                "priceCurrency": "USD",
                "seller": { "@type": "Organization", "name": "TechDirect LLC" }
              }
            }
          </script>
        </head>
        <body>
          <main>
            <h1>Wireless Mouse</h1>
            <div class="availability">Not available for pickup</div>
            <button type="button">Add to cart</button>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const stock = await extractStock($, undefined, defaultPhrases, [], CANONICAL_SELECTOR_ARRAYS.generic_stock_selectors, html);
    const signals = extractFulfillmentSignals($, 'https://www.walmart.com/ip/wireless-mouse/456');

    expect(stock.status).toBe('in_stock');
    expect(signals.isMarketplace).toBe(true);
    expect(signals.isOnlineOnly).toBe(false);
  });

  it('extracts Target Online Exclusive with schema.org/OnlineOnly and Click & Collect negation as in_stock + online_only', async () => {
    const html = `
      <html>
        <body>
          <main class="pdp-main">
            <h1>Desk Lamp</h1>
            <link itemprop="availability" href="https://schema.org/OnlineOnly" />
            <span class="badge">Online Only</span>
            <div class="stock-status">Not available for Click &amp; Collect</div>
            <button type="button">Add to cart</button>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const stock = await extractStock($, undefined, defaultPhrases, [], CANONICAL_SELECTOR_ARRAYS.generic_stock_selectors, html);
    const signals = extractFulfillmentSignals($, 'https://www.target.com.au/p/desk-lamp/789');

    expect(stock.status).toBe('in_stock');
    expect(signals.isMarketplace).toBe(false);
    expect(signals.isOnlineOnly).toBe(true);
  });

  it.each([
    ['disabled attribute', '<button disabled>Add to Cart</button>'],
    ['aria-disabled=true', '<button aria-disabled="true">Add to Cart</button>'],
    ['disabled class', '<button class="btn disabled">Add to Cart</button>'],
    ['is-disabled class', '<button class="btn is-disabled">Buy Now</button>'],
    ['disabled Add to Trolley', '<button disabled>Add to Trolley</button>'],
    ['disabled fieldset ancestor', '<fieldset disabled><button>Add to Cart</button></fieldset>'],
    ['display:none inline style', '<button style="display: none">Add to Cart</button>'],
    ['d-none class', '<button class="d-none">Add to Cart</button>'],
  ])('does not treat %s as an active buy CTA on an out-of-stock page', (_label, buttonHtml) => {
    const html = `
      <html><body><main>
        <h1>Sold Out Item</h1>
        <div class="status">Out of stock</div>
        ${buttonHtml}
      </main></body></html>
    `;
    const result = checkGenericStockPhrases(cheerio.load(html), defaultPhrases);
    expect(result?.value).toBe('out_of_stock');
  });

  it('ignores Buy Now links inside header/nav/footer/aside when checking active buy CTAs', () => {
    const html = `
      <html><body>
        <header><a href="/promo" class="btn">Buy Now</a></header>
        <main>
          <h1>Sold Out Item</h1>
          <div>Out of stock</div>
        </main>
        <footer><button>Add to cart</button></footer>
      </body></html>
    `;
    const result = checkGenericStockPhrases(cheerio.load(html), defaultPhrases);
    expect(result?.value).toBe('out_of_stock');
  });

  it('does not treat passive in-stock tokens on buttons (Notify me / Clearance) as active buy CTAs', () => {
    const html = `
      <html><body><main>
        <div>Out of stock</div>
        <button type="button">Notify me when available</button>
        <a href="/clearance" class="btn">Shop Clearance</a>
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(html), defaultPhrases)?.value).toBe('out_of_stock');
  });

  it('respects precedence: JSON-LD OutOfStock, site-specific OOS, and pre_order all beat an active Add to Cart CTA', async () => {
    const jsonLdOosHtml = `
      <html>
        <head>
          <script type="application/ld+json">
            {"@type":"Product","offers":{"@type":"Offer","availability":"https://schema.org/OutOfStock"}}
          </script>
        </head>
        <body><main><button>Add to Cart</button></main></body>
      </html>
    `;
    const jsonLdRes = await extractStock(cheerio.load(jsonLdOosHtml), undefined, defaultPhrases, [], [], jsonLdOosHtml);
    expect(jsonLdRes.status).toBe('out_of_stock');

    const siteSpecificHtml = `
      <html><body><main>
        <div class="custom-stock">Sold Out</div>
        <button>Add to Cart</button>
      </main></body></html>
    `;
    const siteRes = await extractStock(
      cheerio.load(siteSpecificHtml),
      { stock_selectors: ['.custom-stock'] } as Partial<RetailerConfig>,
      defaultPhrases,
      [],
      [],
      siteSpecificHtml
    );
    expect(siteRes.status).toBe('out_of_stock');

    const preOrderHtml = `
      <html><body><main>
        <div>Pre-order now</div>
        <button>Add to Cart</button>
      </main></body></html>
    `;
    const preRes = await extractStock(cheerio.load(preOrderHtml), undefined, defaultPhrases, [], [], preOrderHtml);
    expect(preRes.status).toBe('pre_order');
  });

  it('recognizes schema.org/onlineonly in checkGenericStockPhrases', () => {
    const html = `<html><body><main><div>https://schema.org/OnlineOnly</div></main></body></html>`;
    expect(checkGenericStockPhrases(cheerio.load(html), defaultPhrases)?.value).toBe('in_stock');
  });
});

describe('issue #261: extractFulfillmentSignals false-positive guards', () => {
  it('avoids false positives for 1P sellers, carriers, units of measure, footers, prose, and missing domain context', () => {
    const carrierHtml = `
      <html><body><main>
        <p>Shipped by Australia Post. Shipped by FedEx or standard courier.</p>
      </main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(carrierHtml), 'https://www.bigw.com.au/p/1').isMarketplace).toBe(false);

    const unitHtml = `
      <html><body><main>
        <p>Fabric sold by the metre. Produce sold by weight. Screws sold by each.</p>
      </main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(unitHtml), 'https://www.bunnings.com.au/p/1').isMarketplace).toBe(false);

    const footerNavHtml = `
      <html><body>
        <nav><a href="/marketplace">Marketplace</a></nav>
        <main><h1>Coffee Mug</h1><p>A great mug for your home marketplace setup.</p></main>
        <footer><a href="/sell">Sell on our Marketplace</a></footer>
      </body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(footerNavHtml), 'https://www.example.com/p/1').isMarketplace).toBe(false);

    const firstPartyHtml = `
      <html><body><main>
        <div>Sold and shipped by Walmart</div>
      </main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(firstPartyHtml), 'https://www.walmart.com/ip/1').isMarketplace).toBe(false);

    const noDomainHtml = `
      <html><head>
        <script type="application/ld+json">
          {"@type":"Product","offers":{"@type":"Offer","seller":{"@type":"Organization","name":"Apple"}}}
        </script>
      </head><body><main><h1>AirPods</h1></main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(noDomainHtml)).isMarketplace).toBe(false);
  });

  it('detects "Sold and shipped by <3P vendor>" while stripping trailing UI noise', () => {
    const html = `
      <html><body><main>
        <div>Sold and shipped by GadgetsCo Free shipping returns</div>
      </main></body></html>
    `;
    const res = extractFulfillmentSignals(cheerio.load(html), 'https://www.walmart.com/ip/1');
    expect(res.isMarketplace).toBe(true);
    expect(res.signals.some(s => s.includes('GadgetsCo'))).toBe(true);
  });
});

describe('issue #261: full denoiseDomForExtraction + extractMetadata pipeline', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('preserves stock=in_stock and extracts fulfillment flags through denoising and metadata orchestration', async () => {
    vi.doMock('../../src/utils/cache', () => ({
      settingsCache: {
        getGenericPreOrderPhrases: async () => CANONICAL_SELECTOR_ARRAYS.generic_pre_order_phrases,
        getGenericOutOfStockPhrases: async () => CANONICAL_SELECTOR_ARRAYS.generic_out_of_stock_phrases,
        getGenericInStockPhrases: async () => CANONICAL_SELECTOR_ARRAYS.generic_in_stock_phrases,
        getGenericFulfillmentNegationPhrases: async () => CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases,
        getGenericStockSelectors: async () => CANONICAL_SELECTOR_ARRAYS.generic_stock_selectors,
        getNameSelectors: async () => CANONICAL_SELECTOR_ARRAYS.generic_name_selectors,
        getImageSelectors: async () => CANONICAL_SELECTOR_ARRAYS.generic_image_selectors,
        getRetailerNameSelectors: async () => CANONICAL_SELECTOR_ARRAYS.generic_retailer_name_selectors,
        getAISettings: async () => ({ jsonld_name_key: 'name', jsonld_image_key: 'image', jsonld_price_key: 'price' }),
        get: async () => 'true',
      },
    }));

    const { denoiseDomForExtraction } = await import('../../src/services/scraper/extractors/dom-denoiser');
    const { extractMetadata } = await import('../../src/services/scraper/metadata');

    const html = `
      <html>
        <head><title>Air Fryer | Big W</title></head>
        <body>
          <main class="product-detail">
            <h1>Air Fryer 5L</h1>
            <img class="product-image" src="https://cdn.example.com/airfryer.jpg" />
            <div class="badge">Online Only</div>
            <div class="badge">Big W Market</div>
            <div>Sold by KitchenPro</div>
            <div class="availability">Not available in store</div>
            <button type="button">Add to cart</button>
          </main>
          <section class="recommendations-carousel">
            <div class="availability">Out of stock</div>
          </section>
        </body>
      </html>
    `;

    const $ = cheerio.load(html);
    denoiseDomForExtraction(
      $,
      undefined,
      [...CANONICAL_SELECTOR_ARRAYS.generic_stock_selectors, ...CANONICAL_SELECTOR_ARRAYS.generic_name_selectors],
      CANONICAL_SELECTOR_ARRAYS.generic_exclusion_selectors
    );

    const result: ScrapedProductWithVoting = {
      name: null,
      price: null,
      imageUrl: null,
      url: 'https://www.bigw.com.au/product/air-fryer/p/999',
      stockStatus: 'unknown',
      aiStatus: null,
      priceCandidates: [],
      needsReview: false,
      html,
    };
    const steps: string[] = [];

    await extractMetadata($, undefined, steps, result, result.url);

    expect(result.stockStatus).toBe('in_stock');
    expect(result.isMarketplace).toBe(true);
    expect(result.isOnlineOnly).toBe(true);
    expect(steps.some(s => s.startsWith('Extract | Fulfillment | Signals:'))).toBe(true);
  });
});

describe('issue #261: adversarial e-commerce edge cases', () => {
  const defaultPhrases = {
    pre: CANONICAL_SELECTOR_ARRAYS.generic_pre_order_phrases,
    oos: CANONICAL_SELECTOR_ARRAYS.generic_out_of_stock_phrases,
    is: CANONICAL_SELECTOR_ARRAYS.generic_in_stock_phrases,
    fulfillmentNegation: CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases,
  };

  it('rejects Buy-Now-Pay-Later (Afterpay / Klarna) CTAs on sold-out pages', () => {
    const html = `
      <html><body><main>
        <h1>Sold Out Jacket</h1>
        <div class="stock-status">Out of stock</div>
        <button type="button">Buy now, pay later with Afterpay</button>
        <a href="/klarna" class="btn">Buy now pay later with Klarna</a>
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(html), defaultPhrases)?.value).toBe('out_of_stock');
  });

  it('rejects FAQ / informational links and >60-char marketing buttons containing CTA words', () => {
    const html = `
      <html><body><main>
        <h1>Sold Out Console</h1>
        <div>Currently unavailable</div>
        <a href="/faq" class="btn">Why can't I add to cart right now?</a>
        <a href="/promo" class="btn">Buy now and enjoy our extended 30 day member warranty coverage across all stores</a>
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(html), defaultPhrases)?.value).toBe('out_of_stock');
  });

  it.each([
    ['Mui-disabled', '<button class="MuiButton-root Mui-disabled">Add to cart</button>'],
    ['BEM button--disabled', '<button class="pdp-cta button--disabled">Add to Cart</button>'],
    ['BEM add-to-cart--disabled', '<button class="add-to-cart--disabled">Add to Cart</button>'],
    ['data-disabled="true"', '<button data-disabled="true">Buy Now</button>'],
  ])('treats %s as disabled on an out-of-stock page', (_label, buttonHtml) => {
    const html = `
      <html><body><main>
        <div>Out of stock</div>
        ${buttonHtml}
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(html), defaultPhrases)?.value).toBe('out_of_stock');
  });

  it('ignores active Add to Cart buttons inside frequently-bought-together or upsell widgets inside <main>', () => {
    const html = `
      <html><body><main>
        <h1>Main Product</h1>
        <div class="stock-status">Currently out of stock</div>
        <button disabled>Add to Cart</button>
        <section class="frequently-bought-together">
          <h2>Frequently Bought Together</h2>
          <button type="button">Add to Cart</button>
        </section>
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(html), defaultPhrases)?.value).toBe('out_of_stock');
  });

  it.each([
    'Not available in stores',
    'Out of stock at your store',
    'Not available for pick-up',
    'Not available for pick up',
  ])('masks plural/store-specific negation %j when paired with an active Add to Cart button', (negation) => {
    const html = `
      <html><body><main>
        <div class="availability">${negation}</div>
        <button type="button">Add to Cart</button>
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(html), defaultPhrases)?.value).toBe('in_stock');
  });

  it('does NOT mask inverse online-unavailability ("Not available for online delivery")', () => {
    const html1 = `<html><body><main><div>Not available for online delivery</div></main></body></html>`;
    const html2 = `<html><body><main><div>Not available for delivery</div></main></body></html>`;

    expect(checkGenericStockPhrases(cheerio.load(html1), defaultPhrases)?.value).toBe('out_of_stock');
    expect(checkGenericStockPhrases(cheerio.load(html2), defaultPhrases)?.value).toBe('out_of_stock');
  });

  it('still reports out_of_stock when a masked store notice coexists with genuine online OOS text', () => {
    const html = `
      <html><body><main>
        <div class="availability">Not available in store. Currently out of stock online.</div>
        <button disabled>Add to Cart</button>
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(html), defaultPhrases)?.value).toBe('out_of_stock');
  });

  it('returns unknown, naming the notice, when only a masked store notice is present with no buy button or other stock text', () => {
    const html = `
      <html><body><main>
        <div class="availability">Not available in store</div>
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(html), defaultPhrases)).toMatchObject({
      value: 'unknown',
      context: 'not available in store',
    });
  });

  it('reads the primary product isHomeDeliveryOnly=false in __NEXT_DATA__ without being overridden by recommendations', () => {
    const html = `
      <html>
        <head>
          <script>window.__NEXT_DATA__ = {"product":{"isHomeDeliveryOnly":false},"recommendations":[{"isHomeDeliveryOnly":true}]};</script>
        </head>
        <body><main><h1>Toaster</h1></main></body>
      </html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(html), 'https://www.bigw.com.au/p/1').isOnlineOnly).toBe(false);
  });

  it('ignores Online Only and Sold by ThirdPartyCo inside related-products carousels', () => {
    const html = `
      <html><body><main>
        <h1>First Party Kettle</h1>
        <section class="related-products">
          <span>Online Only</span>
          <span>Sold by ThirdPartyCo</span>
        </section>
      </main></body></html>
    `;
    const signals = extractFulfillmentSignals(cheerio.load(html), 'https://www.bigw.com.au/p/1');
    expect(signals.isOnlineOnly).toBe(false);
    expect(signals.isMarketplace).toBe(false);
  });

  it('does not trigger isOnlineOnly on negated "not online only" prose', () => {
    const html = `<html><body><main><p>Available everywhere, not online only.</p></main></body></html>`;
    expect(extractFulfillmentSignals(cheerio.load(html), 'https://www.bigw.com.au/p/1').isOnlineOnly).toBe(false);
  });

  it('flags short 3P vendor "Big" on bigw.com.au and explicit marketplace brands in JSON-LD', () => {
    const shortVendorHtml = `<html><body><main><div>Sold by Big</div></main></body></html>`;
    expect(extractFulfillmentSignals(cheerio.load(shortVendorHtml), 'https://www.bigw.com.au/p/1').isMarketplace).toBe(true);

    const bigWMarketJsonLd = `
      <html><head><script type="application/ld+json">
        {"@type":"Product","offers":{"@type":"Offer","seller":{"@type":"Organization","name":"Big W Market"}}}
      </script></head><body><main><h1>Item</h1></main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(bigWMarketJsonLd), 'https://www.bigw.com.au/p/1').isMarketplace).toBe(true);

    const walmartMarketJsonLd = `
      <html><head><script type="application/ld+json">
        {"@type":"Product","offers":{"@type":"Offer","seller":{"@type":"Organization","name":"Walmart Marketplace"}}}
      </script></head><body><main><h1>Item</h1></main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(walmartMarketJsonLd), 'https://www.walmart.com/ip/1').isMarketplace).toBe(true);
  });

  it('matches 1P seller on regional/shop subdomains (shop.coles.com.au -> Coles)', () => {
    const html = `
      <html><head><script type="application/ld+json">
        {"@type":"Product","offers":{"@type":"Offer","seller":{"@type":"Organization","name":"Coles"}}}
      </script></head><body><main><h1>Milk</h1></main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(html), 'https://shop.coles.com.au/p/1').isMarketplace).toBe(false);
  });

  it('handles multi-offer JSON-LD: 1P Buy Box + secondary 3P offer is not marketplace, while OOS 1P + InStock 3P is marketplace', () => {
    const firstPartyBuyBoxHtml = `
      <html><head><script type="application/ld+json">
        {
          "@type":"Product",
          "offers":[
            {"@type":"Offer","availability":"https://schema.org/InStock","seller":{"@type":"Organization","name":"Walmart"}},
            {"@type":"Offer","availability":"https://schema.org/InStock","seller":{"@type":"Organization","name":"ResellerXYZ"}}
          ]
        }
      </script></head><body><main><h1>TV</h1></main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(firstPartyBuyBoxHtml), 'https://www.walmart.com/ip/1').isMarketplace).toBe(false);

    const thirdPartyBuyBoxHtml = `
      <html><head><script type="application/ld+json">
        {
          "@type":"Product",
          "offers":[
            {"@type":"Offer","availability":"https://schema.org/OutOfStock","seller":{"@type":"Organization","name":"Walmart"}},
            {"@type":"Offer","availability":"https://schema.org/InStock","seller":{"@type":"Organization","name":"ResellerXYZ"}}
          ]
        }
      </script></head><body><main><h1>TV</h1></main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(thirdPartyBuyBoxHtml), 'https://www.walmart.com/ip/1').isMarketplace).toBe(true);
  });
});

describe('issue #261: store notices are not proof of online stock', () => {
  const defaultPhrases = {
    pre: CANONICAL_SELECTOR_ARRAYS.generic_pre_order_phrases,
    oos: CANONICAL_SELECTOR_ARRAYS.generic_out_of_stock_phrases,
    is: CANONICAL_SELECTOR_ARRAYS.generic_in_stock_phrases,
    fulfillmentNegation: CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases,
  };
  const statusOf = async (body: string) => {
    const html = `<html><body><main>${body}</main></body></html>`;
    const { status } = await extractStock(
      cheerio.load(html), undefined, defaultPhrases, [], CANONICAL_SELECTOR_ARRAYS.generic_stock_selectors, html
    );
    return status;
  };

  it.each([
    ['notice in a stock element, dead button', '<div class="availability">Not available in store</div><button disabled>Add to cart</button>', 'out_of_stock'],
    ['notice in prose, dead button', '<p>Not available in store</p><button disabled>Add to cart</button>', 'out_of_stock'],
    ['notice plus a weak in-stock word', '<p>Out of stock in store</p><p>Available in 3 colours</p>', 'unknown'],
    ['notice alone in a stock element', '<div class="availability">Not available in store</div>', 'unknown'],
    ['notice next to an explicit in-stock element', '<div class="availability">In stock online. Not available in store</div>', 'in_stock'],
    ['notice plus an active button', '<p>Not available in store</p><button>Add to cart</button>', 'in_stock'],
  ])('%s', async (_label, body, expected) => {
    expect(await statusOf(body)).toBe(expected);
  });

  it.each([
    'Not available in store or online',
    'Out of stock in stores and online.',
    'Not available for pickup or delivery',
    'Unavailable in store & online',
    'Out of stock for pickup and for shipping',
  ])('does not mask %j, which covers online too', async (notice) => {
    expect(await statusOf(`<p>${notice}</p><p>On sale</p>`)).toBe('out_of_stock');
  });

  it('still masks a notice followed by "and online only"', () => {
    expect(maskFulfillmentNegationPhrases('Not available in store and online only')).not.toContain('available');
  });
});

describe('issue #261: buy button detector, phrase and guard matrix', () => {
  const phrases = {
    pre: CANONICAL_SELECTOR_ARRAYS.generic_pre_order_phrases,
    oos: CANONICAL_SELECTOR_ARRAYS.generic_out_of_stock_phrases,
    is: CANONICAL_SELECTOR_ARRAYS.generic_in_stock_phrases,
    fulfillmentNegation: CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases,
  };
  const check = (body: string) =>
    checkGenericStockPhrases(cheerio.load(`<html><body><main><p>Sold out</p>${body}</main></body></html>`), phrases);

  const labels = [
    'Add to cart', 'Add to basket', 'Add to bag', 'Add to trolley',
    'Buy now', 'Buy it now', 'Purchase now', 'Order now',
    'In den Warenkorb', 'Ajouter au panier', 'Añadir al carrito', 'Aggiungi al carrello',
  ];

  it.each(labels)('%s: an enabled button beats stray out-of-stock text', (label) => {
    for (const html of [
      `<button>${label}</button>`,
      `<input type="submit" value="${label}">`,
      `<div role="button" aria-label="${label}"></div>`,
      `<div class="hidden md:block"><button>${label}</button></div>`,
    ]) {
      expect(check(html), html).toMatchObject({ value: 'in_stock', context: 'active-buy-button' });
    }
  });

  it.each(labels)('%s: a dead, hidden or unrelated button does not', (label) => {
    for (const html of [
      `<button disabled>${label}</button>`,
      `<button disabled="false">${label}</button>`,
      `<button aria-disabled="true">${label}</button>`,
      `<button data-available="false">${label}</button>`,
      `<button class="btn--sold-out">${label}</button>`,
      `<button style="display:none">${label}</button>`,
      `<div class="d-none"><button>${label}</button></div>`,
      `<div class="hidden"><button>${label}</button></div>`,
      `<div aria-hidden="true"><button>${label}</button></div>`,
      `<fieldset disabled><button>${label}</button></fieldset>`,
      `<template><button>${label}</button></template>`,
      `<dialog><button>${label}</button></dialog>`,
      `<nav><button>${label}</button></nav>`,
      `<section class="you-may-also-like"><button>${label}</button></section>`,
      `<section class="recently-viewed"><button>${label}</button></section>`,
      `<section class="product-carousel"><button>${label}</button></section>`,
    ]) {
      expect(check(html)?.value, html).toBe('out_of_stock');
    }
  });

  it.each([
    'Buy now, pay later', 'Buy now with Klarna', 'Buy now, pay in 3', 'Buy now, pay monthly',
    'Buy now, pay over time', 'Pre order now', 'Pre-order now', 'Back order now',
  ])('%s is not a buy button, even beside a disabled cart button', (label) => {
    expect(check(`<button>${label}</button><button disabled>Add to cart</button>`)?.value).not.toBe('in_stock');
  });
});

describe('issue #261: fulfillment signals on minified markup and prose', () => {
  const signals = (body: string, url = 'https://www.bigw.com.au/p/1') =>
    extractFulfillmentSignals(cheerio.load(`<html><body><main>${body}</main></body></html>`), url);

  it('reads labels that have no whitespace between elements', () => {
    expect(signals('<span>Online Only</span><div>Sold by PartnerTech</div><b>Qty</b>')).toMatchObject({
      isOnlineOnly: true,
      isMarketplace: true,
    });
  });

  it.each([
    'Order today, shipped by Monday',
    'Will be shipped by December 24',
    'Shipped by 24 December',
    'Our rugs are sold by hand in small markets',
  ])('does not treat %j as a third-party seller', (text) => {
    expect(signals(`<p>${text}</p>`).isMarketplace).toBe(false);
  });

  it('recognises the brand behind a nested store subdomain', () => {
    expect(signals('<p>Sold by Bambu Lab EU</p>', 'https://eu.store.bambulab.com/p').isMarketplace).toBe(false);
  });
});
