import { describe, it, expect } from 'vitest';
import * as cheerio from 'cheerio';
import { checkGenericStockPhrases } from '../../src/services/scraper/extractors/stock/generic';
import { checkCustomStockSelectors } from '../../src/services/scraper/extractors/stock/custom';

describe('checkGenericStockPhrases Unit Tests', () => {
  const phrases = {
    pre: ['preorder', 'pre-order'],
    oos: ['out of stock', 'sold out', 'not available'],
    is: ['add to cart', 'in stock', 'buy now']
  };

  it('should not flag a product as in_stock just because "clearance" is in a sidebar menu', () => {
    const html = `
      <html>
        <body>
          <div class="sidebar">
            <a href="/clearance">Shop Clearance Items</a>
          </div>
          <main class="product-detail">
            <h1>My Product</h1>
            <div class="stock-status">Currently Unavailable</div>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, phrases);
    expect(result).toBeNull();
  });

  it('should not flag a product as in_stock if clearance is in the body of a flat HTML document', () => {
    const html = `
      <html>
        <body>
          <div class="header">
            <a href="/clearance">Shop Clearance Items</a>
          </div>
          <h1>My Product</h1>
          <div class="stock-status">Currently Unavailable</div>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, phrases);
    expect(result).toBeNull();
  });

  it('should prioritize schema.org/outofstock over add to cart button', () => {
    const html = `
      <html>
        <body>
          <main>
            <div class="availability">http://schema.org/outofstock</div>
            <button class="add-to-cart">Add to Cart</button>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, phrases);
    expect(result).not.toBeNull();
    expect(result?.value).toBe('out_of_stock');
  });

  it('should prioritize generic OOS phrases over general in_stock phrases, preventing available substring traps', () => {
    // Both "Currently Unavailable" contains "available".
    // Under inverted priority, checking "available" first would return in_stock.
    // We expect out_of_stock since out_of_stock checks happen first.
    const customPhrases = {
      pre: ['preorder', 'pre-order'],
      oos: ['out of stock', 'sold out', 'not available', 'currently unavailable'],
      is: ['add to cart', 'in stock', 'buy now', 'available']
    };
    const html = `
      <html>
        <body>
          <main>
            <div class="stock-status">Currently Unavailable</div>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, customPhrases);
    expect(result).not.toBeNull();
    expect(result?.value).toBe('out_of_stock');
  });

  it('should prioritize pre_order phrases over general in_stock phrases', () => {
    // "Available for Pre-Order" contains "available" and "pre-order".
    // We expect pre_order since pre_order checks happen before in_stock checks.
    const customPhrases = {
      pre: ['preorder', 'pre-order'],
      oos: ['out of stock', 'sold out', 'not available', 'currently unavailable'],
      is: ['add to cart', 'in stock', 'buy now', 'available']
    };
    const html = `
      <html>
        <body>
          <main>
            <div class="stock-status">Available for Pre-Order</div>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, customPhrases);
    expect(result).not.toBeNull();
    expect(result?.value).toBe('pre_order');
  });

  it('should ignore text inside script and style blocks during phrase matching', () => {
    const html = `
      <html>
        <body>
          <main>
            <script>
              const config = { status: "out of stock" };
            </script>
            <style>
              .out-of-stock { color: red; }
            </style>
            <h1>My Product</h1>
            <div class="buy-box">
              <button>Buy now</button>
            </div>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, phrases);
    // If it read the script, it would return 'out_of_stock'.
    // We expect it to find 'Buy now' and return 'in_stock'.
    expect(result).not.toBeNull();
    expect(result?.value).toBe('in_stock');
  });

  it('prioritizes an active Add to Cart button over stray OOS prose such as "discontinued" (issue #346)', () => {
    const customPhrases = {
      pre: ['preorder', 'pre-order'],
      oos: ['out of stock', 'sold out', 'not available', 'discontinued', 'notify me when available'],
      is: ['add to cart', 'in stock', 'buy now', 'available']
    };
    const html = `
      <html>
        <body>
          <main>
            <h1>Ozlo Sleepbuds</h1>
            <p class="press-quote">"They've got everything that made the discontinued Bose Sleepbuds good, plus a few new tricks." - The Verge</p>
            <button class="opd2-pricing__atc" type="button" data-variant-id="48064703791330">
              <span class="opd2-pricing__atc-label">Add to Cart</span>
            </button>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, customPhrases);
    expect(result).not.toBeNull();
    expect(result?.value).toBe('in_stock');
    expect(result?.context).toBe('active-buy-button');
  });

  it('strips closed dialog and hidden containers inside checkGenericStockPhrases even without prior denoising (issue #346)', () => {
    const customPhrases = {
      pre: ['preorder', 'pre-order'],
      oos: ['out of stock', 'sold out', 'notify me when available'],
      is: ['add to cart', 'in stock', 'buy now']
    };
    const withButtonHtml = `
      <html>
        <body>
          <main>
            <h1>Sleepbuds</h1>
            <button class="opd2-pricing__atc" type="button">Add to Cart</button>
            <dialog id="ozlo-bis-modal" class="ozlo-bis">
              <h2>Notify me when available</h2>
              <p>We sold out faster than expected.</p>
            </dialog>
          </main>
        </body>
      </html>
    `;
    const $withButton = cheerio.load(withButtonHtml);
    const buttonResult = checkGenericStockPhrases($withButton, customPhrases);
    expect(buttonResult?.value).toBe('in_stock');
    expect(buttonResult?.context).toBe('active-buy-button');

    const textOnlyHtml = `
      <html>
        <body>
          <main>
            <h1>Sleepbuds</h1>
            <div class="availability">In Stock</div>
            <dialog id="ozlo-bis-modal" class="ozlo-bis">
              <h2>Notify me when available</h2>
              <p>We sold out faster than expected.</p>
            </dialog>
          </main>
        </body>
      </html>
    `;
    const $textOnly = cheerio.load(textOnlyHtml);
    const textResult = checkGenericStockPhrases($textOnly, customPhrases);
    expect(textResult?.value).toBe('in_stock');
    expect(textResult?.context).toBe('generic-is-phrases');
  });

  it.each([
    ['disabled attribute', '<button class="opd2-pricing__atc" disabled>Add to Cart</button><p>Sold out</p>'],
    ['is-soldout class', '<button class="opd2-pricing__atc is-soldout">Add to Cart</button><p>Sold out</p>'],
    ['aria-disabled="true"', '<button aria-disabled="true">Add to Cart</button><p>Out of stock</p>'],
    ['inline display:none on button', '<button style="display: none">Add to Cart</button><p>Sold out</p>'],
    ['inline display:none on ancestor', '<div style="display: none"><button>Add to Cart</button></div><p>Out of stock</p>'],
    ['disabled input submit', '<input type="submit" value="Add to Cart" disabled><p>Sold out</p>'],
  ])('does not let an inactive Add to Cart button (%s) override OOS phrases', (_, bodyHtml) => {
    const html = `<html><body><main>${bodyHtml}</main></body></html>`;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, phrases);
    expect(result).not.toBeNull();
    expect(result?.value).toBe('out_of_stock');
    expect(result?.context).toBe('generic-oos-phrases');
  });

  it('recognizes an active input[type="submit"] Add to Cart button over stray OOS prose', () => {
    const customPhrases = {
      pre: ['preorder', 'pre-order'],
      oos: ['out of stock', 'sold out', 'discontinued'],
      is: ['add to cart', 'in stock', 'buy now']
    };
    const html = `
      <html>
        <body>
          <main>
            <p>Replaced the discontinued previous model.</p>
            <input type="submit" value="Add to Cart">
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, customPhrases);
    expect(result?.value).toBe('in_stock');
    expect(result?.context).toBe('active-buy-button');
  });

  it('does not treat a "Notify me when available" button as an active buy button when phrases.is contains "available"', () => {
    const customPhrases = {
      pre: ['preorder', 'pre-order'],
      oos: ['out of stock', 'sold out', 'notify me when available'],
      is: ['add to cart', 'in stock', 'buy now', 'available']
    };
    const html = `
      <html>
        <body>
          <main>
            <button type="button">Notify me when available</button>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, customPhrases);
    expect(result?.value).toBe('out_of_stock');
    expect(result?.context).toBe('generic-oos-phrases');
  });

  it('still prioritizes pre_order phrases when pre-order copy appears alongside an Add to Cart button', () => {
    const html = `
      <html>
        <body>
          <main>
            <p>Pre-order — ships next month</p>
            <button type="button">Add to Cart</button>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, phrases);
    expect(result?.value).toBe('pre_order');
    expect(result?.context).toBe('generic-pre-phrases');
  });

  it('preserves responsive d-none d-md-block containers with an active Add to Cart button', () => {
    const customPhrases = {
      pre: ['preorder', 'pre-order'],
      oos: ['out of stock', 'sold out', 'discontinued'],
      is: ['add to cart', 'in stock', 'buy now']
    };
    const html = `
      <html>
        <body>
          <main>
            <p>Successors to the discontinued first-gen model.</p>
            <div class="d-none d-md-block">
              <button type="button">Add to Cart</button>
            </div>
          </main>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const result = checkGenericStockPhrases($, customPhrases);
    expect(result?.value).toBe('in_stock');
    expect(result?.context).toBe('active-buy-button');
  });
});

describe('checkCustomStockSelectors Unit Tests', () => {
  const globalPhrases = {
    pre: ['preorder', 'pre-order'],
    oos: ['out of stock', 'sold out', 'not available'],
    is: ['add to cart', 'in stock', 'buy now']
  };

  it('should process custom stock selectors using text matching', () => {
    const html = `
      <html>
        <body>
          <div class="custom-stock">SOLD OUT</div>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const domainConfig = {
      stock_selectors: ['.custom-stock']
    };
    const candidates = checkCustomStockSelectors($, domainConfig, globalPhrases);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].value).toBe('out_of_stock');
  });

  it('should process custom stock selectors with attribute values', () => {
    const html = `
      <html>
        <body>
          <div class="stock-info" data-avail="in stock">Some text</div>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const domainConfig = {
      stock_selectors: ['.stock-info::attr(data-avail)']
    };
    const candidates = checkCustomStockSelectors($, domainConfig, globalPhrases);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].value).toBe('in_stock');
  });

  it('should process custom stock selectors with equals modifier', () => {
    const html = `
      <html>
        <body>
          <div class="pdp-form" data-preorder="true">Form content</div>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const domainConfig = {
      stock_selectors: ['.pdp-form::attr(data-preorder)::equals(true)->pre_order']
    };
    const candidates = checkCustomStockSelectors($, domainConfig, globalPhrases);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].value).toBe('pre_order');
    expect(candidates[0].selector).toBe('.pdp-form::attr(data-preorder)::equals(true)->pre_order');
  });

  it('should skip phrase-checks and return nothing if modifier does not match', () => {
    const html = `
      <html>
        <body>
          <div class="pdp-form" data-preorder="false">Form content</div>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const domainConfig = {
      stock_selectors: ['.pdp-form::attr(data-preorder)::equals(true)->pre_order']
    };
    // Even though "false" might match OOS phrases in some lists,
    // since the modifier ".pdp-form::attr(data-preorder)::equals(true)->pre_order" has a modifier condition that fails,
    // it should skip standard checks for this selector and return no candidates.
    const candidates = checkCustomStockSelectors($, domainConfig, globalPhrases);
    expect(candidates).toHaveLength(0);
  });

  it('should process custom stock selectors with contains modifier', () => {
    const html = `
      <html>
        <body>
          <div class="stock-alert">We are temporarily sold out of this item</div>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const domainConfig = {
      stock_selectors: ['.stock-alert::contains(sold out)->out_of_stock']
    };
    const candidates = checkCustomStockSelectors($, domainConfig, globalPhrases);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].value).toBe('out_of_stock');
  });

  it('ignores pre-order links inside header and nav when checking generic stock phrases', () => {
    const html = `
      <html>
        <body>
          <header>
            <nav>
              <a href="/category/toys/pre-order/">Toys Pre-Order</a>
            </nav>
          </header>
          <div class="product-page">
            <h1>Little Live Pets Vet Kit</h1>
            <button type="button">Add to Cart</button>
          </div>
        </body>
      </html>
    `;
    const $ = cheerio.load(html);
    const candidate = checkGenericStockPhrases($, globalPhrases);
    expect(candidate?.value).toBe('in_stock');
  });
});

describe('issue #261: fulfillment-channel disambiguation & active buy CTA checks', () => {
  const phrases = {
    pre: ['preorder', 'pre-order'],
    oos: ['out of stock', 'sold out', 'not available', 'currently unavailable', 'unavailable'],
    is: ['add to cart', 'in stock', 'buy now', 'available']
  };

  it('extracts marketplace/online-only items with "Not available in store" and an active Add to Cart button as in_stock', async () => {
    const { extractStock } = await import('../../src/services/scraper/extractors/stock');
    const { CANONICAL_SELECTOR_ARRAYS } = await import('../../src/utils/system/cache/SettingsCache');

    const html = `
      <html><body><main>
        <h1>Online Exclusive Kettle</h1>
        <div class="store-availability">Not available in store</div>
        <div class="pickup-status">Not available for pickup</div>
        <div class="click-collect">Unavailable for click &amp; collect</div>
        <div class="stock-note">Out of stock in-store</div>
        <button class="btn-primary">Add to cart</button>
      </main></body></html>
    `;
    const $ = cheerio.load(html);
    const result = await extractStock(
      $,
      undefined,
      { ...phrases, fulfillmentNegation: CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases },
      [],
      CANONICAL_SELECTOR_ARRAYS.generic_stock_selectors,
      html
    );
    expect(result.status).toBe('in_stock');
  });

  it('continues to extract genuine out-of-stock products as out_of_stock', () => {
    const html1 = `<html><body><main><h1>Sold Out Item</h1><p>This item is currently not available</p></main></body></html>`;
    const html2 = `<html><body><main><h1>Sold Out Item</h1><div>Out of stock</div></main></body></html>`;

    expect(checkGenericStockPhrases(cheerio.load(html1), phrases)?.value).toBe('out_of_stock');
    expect(checkGenericStockPhrases(cheerio.load(html2), phrases)?.value).toBe('out_of_stock');
  });

  it('does not treat disabled Add to Cart buttons as active buy CTAs', () => {
    const disabledVariants = [
      '<button disabled>Add to cart</button>',
      '<button aria-disabled="true">Add to cart</button>',
      '<button class="btn disabled">Add to cart</button>',
    ];

    for (const btn of disabledVariants) {
      const html = `
        <html><body><main>
          <h1>Sold Out Item</h1>
          <div class="status">Out of stock</div>
          ${btn}
        </main></body></html>
      `;
      const result = checkGenericStockPhrases(cheerio.load(html), phrases);
      expect(result?.value).toBe('out_of_stock');
    }
  });

  it('lets an active primary purchase CTA beat ambient OOS text, while yielding to schema.org/outofstock and pre_order', () => {
    const activeHtml = `
      <html><body><main>
        <p>Out of stock at your nearest branch</p>
        <button type="button">Add to Cart</button>
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(activeHtml), phrases)?.value).toBe('in_stock');

    const schemaOosHtml = `
      <html><body><main>
        <div>http://schema.org/outofstock</div>
        <button type="button">Add to Cart</button>
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(schemaOosHtml), phrases)?.value).toBe('out_of_stock');

    const preOrderHtml = `
      <html><body><main>
        <div>Available for Pre-Order</div>
        <button type="button">Add to Cart</button>
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(preOrderHtml), phrases)?.value).toBe('pre_order');

    const passiveButtonHtml = `
      <html><body><main>
        <div>Out of stock</div>
        <button type="button">Notify me when available</button>
        <a href="/clearance" class="btn">Shop Clearance</a>
      </main></body></html>
    `;
    expect(checkGenericStockPhrases(cheerio.load(passiveButtonHtml), phrases)?.value).toBe('out_of_stock');
  });

  it('recognizes schema.org/onlineonly in generic token matching', () => {
    const html = `
      <html><body><main>
        <div class="availability">https://schema.org/OnlineOnly</div>
      </main></body></html>
    `;
    const result = checkGenericStockPhrases(cheerio.load(html), phrases);
    expect(result?.value).toBe('in_stock');
  });

  it('supports custom regional fulfillment negation phrases', () => {
    const frHtml = `
      <html><body><main>
        <div>Retrait magasin indisponible</div>
        <button>Ajouter au panier</button>
      </main></body></html>
    `;
    const deHtml = `
      <html><body><main>
        <div>Nicht im Markt verfügbar</div>
        <button>In den Warenkorb</button>
      </main></body></html>
    `;
    const regionalPhrases = {
      pre: ['précommande', 'vorbestellen'],
      oos: ['indisponible', 'nicht verfügbar', 'out of stock'],
      is: ['ajouter au panier', 'in den warenkorb'],
      fulfillmentNegation: ['retrait magasin indisponible', 'nicht im markt verfügbar'],
    };

    expect(checkGenericStockPhrases(cheerio.load(frHtml), regionalPhrases)?.value).toBe('in_stock');
    expect(checkGenericStockPhrases(cheerio.load(deHtml), regionalPhrases)?.value).toBe('in_stock');
  });
});

describe('issue #261: fulfillment signal extraction (Online Only / Marketplace)', () => {
  it('detects isOnlineOnly via badges, schema.org/OnlineOnly, and isHomeDeliveryOnly script flags', async () => {
    const { extractFulfillmentSignals } = await import('../../src/services/scraper/metadata/fulfillment');

    const badgeHtml = `<html><body><main><span class="badge">Online Only</span></main></body></html>`;
    expect(extractFulfillmentSignals(cheerio.load(badgeHtml), 'https://www.bigw.com.au/product/1').isOnlineOnly).toBe(true);

    const deliveryHtml = `<html><body><main><div>Delivery Only</div></main></body></html>`;
    expect(extractFulfillmentSignals(cheerio.load(deliveryHtml), 'https://www.bigw.com.au/product/1').isOnlineOnly).toBe(true);

    const schemaHtml = `<html><body><main><link itemprop="availability" href="https://schema.org/OnlineOnly" /></main></body></html>`;
    expect(extractFulfillmentSignals(cheerio.load(schemaHtml), 'https://www.bigw.com.au/product/1').isOnlineOnly).toBe(true);

    const scriptHtml = `<html><body><script>window.__DATA__ = {"isHomeDeliveryOnly":true};</script><main><h1>Item</h1></main></body></html>`;
    expect(extractFulfillmentSignals(cheerio.load(scriptHtml), 'https://www.bigw.com.au/product/1').isOnlineOnly).toBe(true);
  });

  it('detects isMarketplace for third-party sellers and marketplace badges, without false positives on 1P sellers or footers', async () => {
    const { extractFulfillmentSignals } = await import('../../src/services/scraper/metadata/fulfillment');

    const thirdPartyDom = `
      <html><body><main>
        <h1>Blender</h1>
        <div>Sold by TechDirect</div>
      </main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(thirdPartyDom), 'https://www.bigw.com.au/p/123').isMarketplace).toBe(true);

    const marketLabelDom = `
      <html><body><main>
        <div class="partner-banner">Big W Market</div>
      </main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(marketLabelDom), 'https://www.bigw.com.au/p/123').isMarketplace).toBe(true);

    const jsonLdThirdParty = `
      <html><head>
        <script type="application/ld+json">
          {"@type": "Product", "name": "Widget", "offers": {"@type": "Offer", "price": "49.99", "seller": {"@type": "Organization", "name": "Acme Electronics"}}}
        </script>
      </head><body><main><h1>Widget</h1></main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(jsonLdThirdParty), 'https://www.walmart.com/ip/1').isMarketplace).toBe(true);

    const firstPartyDom = `
      <html><body><main>
        <div>Sold by Walmart</div>
      </main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(firstPartyDom), 'https://www.walmart.com/ip/1').isMarketplace).toBe(false);

    const firstPartyJsonLd = `
      <html><head>
        <script type="application/ld+json">
          {"@type": "Product", "name": "Widget", "offers": {"@type": "Offer", "price": "49.99", "seller": {"@type": "Organization", "name": "BIG W"}}}
        </script>
      </head><body><main><h1>Widget</h1></main></body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(firstPartyJsonLd), 'https://www.bigw.com.au/p/123').isMarketplace).toBe(false);

    const footerMarketplace = `
      <html><body>
        <main><h1>Normal Item</h1><p>Great for your home marketplace setup.</p></main>
        <footer><a href="/marketplace">Sell on our Marketplace</a></footer>
      </body></html>
    `;
    expect(extractFulfillmentSignals(cheerio.load(footerMarketplace), 'https://www.example.com/p/1').isMarketplace).toBe(false);
  });
});
