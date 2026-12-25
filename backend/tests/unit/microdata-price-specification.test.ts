import { describe, it, expect } from 'vitest';
import * as cheerio from 'cheerio';
import { extractMicrodataPriceCandidates } from '../../src/services/scraper/extractors/microdata-utils';
import { extractJsonLdCandidates } from '../../src/services/scraper/extractors/price-extraction';
import { classifySchemaPriceType } from '../../src/services/scraper/extractors/schema-price-type';

/**
 * Issue #377: schema.org price specifications published as HTML microdata.
 *
 * `extractMicrodataPriceCandidates` walked from `[itemprop="price"]` straight
 * up to the enclosing `Offer`/`Product` scope without ever reading the
 * `priceSpecification` in between -- so a members-only price and a
 * struck-through RRP were both emitted as `schema-microdata`, which is a
 * *standard* price candidate weighted 1.5 in consensus.
 *
 * The visible symptom in the report is a missing `memberPrice`. The real cost
 * is the other direction: on Harris Scarfe's "$179.99, $89.99 for FRIENDS"
 * page, three standard-price candidates entered consensus for one product, so
 * which number got tracked was a question of which way the weights fell.
 *
 * JSON-LD had the mirror-image gap: `isMember` tested only
 * `validForMemberTier`, so a page using `priceType: "Member Price"` without a
 * tier was emitted as a plain `json-ld` standard price.
 */

/** The markup from the issue, verbatim. */
const HARRIS_SCARFE = `
<div itemscope itemtype="http://schema.org/Product">
  <div itemprop="offers" itemscope itemtype="http://schema.org/Offer">
    <meta itemprop="priceCurrency" content="AUD"/>
    <div itemprop="priceSpecification" itemscope itemtype="http://schema.org/UnitPriceSpecification">
      <meta itemprop="price" content="179.99"/>
      <meta itemprop="priceCurrency" content="AUD"/>
      <meta itemprop="priceType" content="https://schema.org/StrikethroughPrice"/>
    </div>
    <div itemprop="priceSpecification" itemscope itemtype="http://schema.org/UnitPriceSpecification">
      <meta itemprop="price" content="89.99"/>
      <meta itemprop="priceType" content="Member Price"/>
      <meta itemprop="priceCurrency" content="AUD"/>
      <meta itemprop="validForMemberTier" content="https://www.harrisscarfe.com.au/welcome#Friends"/>
    </div>
  </div>
</div>`;

const methodsFor = (html: string) => {
  const candidates = extractMicrodataPriceCandidates(cheerio.load(html), 'AUD');
  return new Map(candidates.map(c => [c.price, c.method]));
};

describe('classifySchemaPriceType (#377)', () => {
  it('reads the schema.org URI form, the bare form and the spaced form', () => {
    expect(classifySchemaPriceType({ priceType: 'https://schema.org/StrikethroughPrice' })).toBe('original-price');
    expect(classifySchemaPriceType({ priceType: 'ListPrice' })).toBe('original-price');
    // Not a schema.org enumeration member, but it is what Harris Scarfe emits.
    expect(classifySchemaPriceType({ priceType: 'Member Price' })).toBe('member-price');
    expect(classifySchemaPriceType({ priceType: 'TierBenefitLoyaltyPrice' })).toBe('member-price');
    expect(classifySchemaPriceType({ priceType: 'SalePrice' })).toBe('deal-price');
  });

  it('treats a membership requirement as stronger than any priceType', () => {
    // Harris Scarfe's Friends price carries both. The membership is the
    // stronger statement: it is a price most visitors cannot pay.
    expect(classifySchemaPriceType({ priceType: 'SalePrice', hasMemberTier: true })).toBe('member-price');
  });

  it('leaves an ordinary price unclassified', () => {
    expect(classifySchemaPriceType({})).toBeNull();
    expect(classifySchemaPriceType({ priceType: '' })).toBeNull();
    expect(classifySchemaPriceType({ priceType: 'https://schema.org/InvoicePrice' })).toBeNull();
  });
});

describe('microdata UnitPriceSpecification (#377)', () => {
  it('classifies the Harris Scarfe member and struck-through prices', () => {
    const methods = methodsFor(HARRIS_SCARFE);

    expect(methods.get(89.99)).toBe('member-price');
    expect(methods.get(179.99)).toBe('original-price');
  });

  it('leaves no standard-price candidate for a page that publishes neither', () => {
    const methods = methodsFor(HARRIS_SCARFE);

    // The point of the fix. Before it, both prices were `schema-microdata` and
    // competed against each other as standard prices for the same product.
    expect([...methods.values()]).not.toContain('schema-microdata');
  });

  it('still emits a plain Offer price as a standard candidate', () => {
    const methods = methodsFor(`
      <div itemscope itemtype="http://schema.org/Product">
        <div itemprop="offers" itemscope itemtype="http://schema.org/Offer">
          <meta itemprop="priceCurrency" content="AUD"/>
          <meta itemprop="price" content="49.95"/>
        </div>
      </div>`);

    expect(methods.get(49.95)).toBe('schema-microdata');
  });

  it('still emits a specification price with no priceType as a standard candidate', () => {
    // A `UnitPriceSpecification` is the normal way to publish an ordinary
    // price. Only a classified one is diverted.
    const methods = methodsFor(`
      <div itemscope itemtype="http://schema.org/Product">
        <div itemprop="offers" itemscope itemtype="http://schema.org/Offer">
          <div itemprop="priceSpecification" itemscope itemtype="http://schema.org/UnitPriceSpecification">
            <meta itemprop="price" content="59.95"/>
            <meta itemprop="priceCurrency" content="AUD"/>
          </div>
        </div>
      </div>`);

    expect(methods.get(59.95)).toBe('schema-microdata');
  });

  it('does not let one specification borrow a sibling specification priceType', () => {
    const methods = methodsFor(`
      <div itemscope itemtype="http://schema.org/Product">
        <div itemprop="offers" itemscope itemtype="http://schema.org/Offer">
          <meta itemprop="priceCurrency" content="AUD"/>
          <div itemprop="priceSpecification" itemscope itemtype="http://schema.org/UnitPriceSpecification">
            <meta itemprop="price" content="100.00"/>
            <meta itemprop="priceType" content="https://schema.org/StrikethroughPrice"/>
          </div>
          <div itemprop="priceSpecification" itemscope itemtype="http://schema.org/UnitPriceSpecification">
            <meta itemprop="price" content="80.00"/>
          </div>
        </div>
      </div>`);

    // The second specification has no priceType of its own, so it is the
    // price being charged -- not another struck-through one.
    expect(methods.get(100.0)).toBe('original-price');
    expect(methods.get(80.0)).toBe('schema-microdata');
  });

  it('classifies a member tier with no priceType at all', () => {
    const methods = methodsFor(`
      <div itemscope itemtype="http://schema.org/Product">
        <div itemprop="offers" itemscope itemtype="http://schema.org/Offer">
          <meta itemprop="priceCurrency" content="AUD"/>
          <div itemprop="priceSpecification" itemscope itemtype="http://schema.org/UnitPriceSpecification">
            <meta itemprop="price" content="42.00"/>
            <meta itemprop="validForMemberTier" content="https://shop.test/club"/>
          </div>
        </div>
      </div>`);

    expect(methods.get(42.0)).toBe('member-price');
  });
});

describe('JSON-LD priceType without validForMemberTier (#377)', () => {
  const candidatesFor = (payload: unknown) =>
    extractJsonLdCandidates(
      cheerio.load(`<script type="application/ld+json">${JSON.stringify(payload)}</script>`)
    );

  it('classifies a member priceType with no tier as a member price', () => {
    const candidates = candidatesFor({
      '@type': 'Product',
      offers: {
        '@type': 'Offer',
        priceCurrency: 'AUD',
        priceSpecification: [
          { '@type': 'UnitPriceSpecification', price: 89.99, priceCurrency: 'AUD', priceType: 'Member Price' },
        ],
      },
    });

    expect(candidates.find(c => c.price === 89.99)?.method).toBe('member-price');
  });

  it('classifies TierBenefitLoyaltyPrice as a member price', () => {
    const candidates = candidatesFor({
      '@type': 'Product',
      offers: {
        '@type': 'Offer',
        priceCurrency: 'AUD',
        priceSpecification: [
          {
            '@type': 'UnitPriceSpecification',
            price: 75.0,
            priceCurrency: 'AUD',
            priceType: 'https://schema.org/TierBenefitLoyaltyPrice',
          },
        ],
      },
    });

    expect(candidates.find(c => c.price === 75.0)?.method).toBe('member-price');
  });

  it('still classifies validForMemberTier as a member price', () => {
    const candidates = candidatesFor({
      '@type': 'Product',
      offers: {
        '@type': 'Offer',
        priceCurrency: 'AUD',
        priceSpecification: [
          {
            '@type': 'UnitPriceSpecification',
            price: 60.0,
            priceCurrency: 'AUD',
            validForMemberTier: 'https://shop.test/club',
          },
        ],
      },
    });

    expect(candidates.find(c => c.price === 60.0)?.method).toBe('member-price');
  });

  it('populates descriptive context for microdata candidates without setting selector', () => {
    const html = `
      <div itemscope itemtype="http://schema.org/Product">
        <div itemprop="offers" itemscope itemtype="http://schema.org/Offer">
          <meta itemprop="name" content="Standard Edition" />
          <meta itemprop="sku" content="STD-001" />
          <link itemprop="availability" href="https://schema.org/InStock" />
          <meta itemprop="priceCurrency" content="AUD" />
          <meta itemprop="price" content="129.00" />
        </div>
      </div>`;
    const candidates = extractMicrodataPriceCandidates(cheerio.load(html), 'AUD');
    expect(candidates).toHaveLength(1);
    expect(candidates[0].context).toBe('Standard Edition · InStock');
    expect(candidates[0].selector).toBeUndefined();
  });

  it('does not leak nested seller name into microdata offer context', () => {
    const html = `
      <div itemscope itemtype="http://schema.org/Product">
        <div itemprop="offers" itemscope itemtype="http://schema.org/Offer">
          <div itemprop="seller" itemscope itemtype="http://schema.org/Organization">
            <span itemprop="name">ThirdPartySeller</span>
          </div>
          <link itemprop="availability" href="https://schema.org/InStock/" />
          <meta itemprop="priceCurrency" content="AUD" />
          <meta itemprop="price" content="99.00" />
        </div>
      </div>`;
    const candidates = extractMicrodataPriceCandidates(cheerio.load(html), 'AUD');
    expect(candidates).toHaveLength(1);
    expect(candidates[0].context).toBe('InStock');
  });
});
