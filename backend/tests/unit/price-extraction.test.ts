import { describe, it, expect, vi } from 'vitest';
import * as cheerio from 'cheerio';
import { extractJsonLdCandidates, extractByRegex } from '../../src/services/scraper/extractors/price-extraction';
import { denoiseHtmlForRegex } from '../../src/services/scraper/extractors/dom-denoiser';
import { parsePrice, extractPricesFromText } from '../../src/utils/scraping/price/parser';
import { normalizePrice } from '../../src/utils/scraping/price/normalizer';

// Mock currencyCache to provide predefined sync currencies list
vi.mock('../../src/utils/i18n/currency/cache', () => ({
  currencyCache: {
    getGlobalCurrenciesSync: vi.fn().mockReturnValue([
      { locale: 'en_AU', iso: 'AUD', symbol: '$' },
      { locale: 'en_US', iso: 'USD', symbol: '$' },
      { locale: 'en_GB', iso: 'GBP', symbol: '£' },
      { locale: 'de_DE', iso: 'EUR', symbol: '€' },
      { locale: 'zh_Hans_MO', iso: 'CNY', symbol: '¥' },
      { locale: 'ja_JP', iso: 'JPY', symbol: '¥' },
      { locale: 'hi_IN', iso: 'INR', symbol: '₹' },
      { locale: 'de_CH', iso: 'CHF', symbol: 'CHF' },
      { locale: 'en_CA', iso: 'CAD', symbol: '$' },
      { locale: 'en_NZ', iso: 'NZD', symbol: '$' },
      { locale: 'en_SG', iso: 'SGD', symbol: '$' },
      { locale: 'zh_HK', iso: 'HKD', symbol: '$' }
    ])
  }
}));

describe('extractJsonLdCandidates Unit Tests', () => {
  it('should parse simple JSON-LD price and map € currency correctly', () => {
    const html = `
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "Product",
        "offers": {
          "@type": "Offer",
          "price": "99.99",
          "priceCurrency": "€"
        }
      }
      </script>
    `;
    const $ = cheerio.load(html);
    const results = extractJsonLdCandidates($);
    expect(results).toHaveLength(1);
    expect(results[0].price).toBe(99.99);
    // It should map "€" to "EUR"
    expect(results[0].currency).toBe('EUR');
  });

  it('should recursively find priceSpecification inside JSON-LD', () => {
    const html = `
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "Product",
        "name": "Nested Product",
        "offers": {
          "@type": "AggregateOffer",
          "priceSpecification": {
            "@type": "UnitPriceSpecification",
            "price": 45.50,
            "priceCurrency": "GBP"
          }
        }
      }
      </script>
    `;
    const $ = cheerio.load(html);
    const results = extractJsonLdCandidates($);
    expect(results).toHaveLength(1);
    expect(results[0].price).toBe(45.50);
    expect(results[0].currency).toBe('GBP');
  });
});

describe('extractByRegex Unit Tests', () => {
  it('should extract matching text values using simple regex pattern strings', () => {
    const html = `<div>The price is $129.99 USD today.</div>`;
    const patterns = ['\\$[0-9\\.]+'];
    const matches = extractByRegex(html, patterns);
    expect(matches).toEqual(['$129.99']);
  });

  it('should extract matching captures using regexes wrapped in tilde', () => {
    const html = `<span class="price-val">AUD $45.00</span>`;
    const patterns = ['~AUD \\$([0-9\\.]+)~'];
    const matches = extractByRegex(html, patterns);
    expect(matches).toEqual(['45.00']);
  });

  it('should end when a pattern also matches nothing at all', () => {
    expect(extractByRegex('a 12 b', ['[0-9]*']).filter(Boolean)).toEqual(['12']);
  });

  it('should ignore script contents when combined with denoiseHtmlForRegex', () => {
    const html = `
      <html>
        <head>
          <script>
            window.dataLayer = {
              currency: 'USD',
              productPrice: 1599.00
            };
          </script>
        </head>
        <body>
          <div class="product-price">Our Price: $1,299.00</div>
        </body>
      </html>
    `;
    
    // Pattern to capture any pricing pattern
    const pattern = '~\\$?([0-9,]+\\.[0-9]{2})~';
    
    // Without denoising: matches BOTH 1599.00 (script) and 1,299.00 (body)
    const matchesWithoutDenoise = extractByRegex(html, [pattern]);
    expect(matchesWithoutDenoise).toContain('1599.00');
    expect(matchesWithoutDenoise).toContain('1,299.00');

    // With denoising: only matches body price
    const denoised = denoiseHtmlForRegex(html);
    const matchesWithDenoise = extractByRegex(denoised, [pattern]);
    expect(matchesWithDenoise).not.toContain('1599.00');
    expect(matchesWithDenoise).toContain('1,299.00');
  });
});

describe('parsePrice Robust Currency Normalisation Tests', () => {
  it('should parse prefix currency code like AUD $129.99 and map to AUD', () => {
    const parsed = parsePrice('AUD $129.99', undefined, 'en-AU');
    expect(parsed).not.toBeNull();
    expect(parsed?.price).toBe(129.99);
    expect(parsed?.currency).toBe('AUD');
  });

  it('should parse prefix currency code like USD 45 and map to USD', () => {
    const parsed = parsePrice('USD 45', undefined, 'en-US');
    expect(parsed).not.toBeNull();
    expect(parsed?.price).toBe(45);
    expect(parsed?.currency).toBe('USD');
  });

  it('should resolve ambiguous symbol $ to AUD when locale hint is en-AU', () => {
    const parsed = parsePrice('$150.00', undefined, 'en-AU');
    expect(parsed).not.toBeNull();
    expect(parsed?.price).toBe(150.00);
    expect(parsed?.currency).toBe('AUD');
  });

  it('should resolve ambiguous symbol $ to USD when locale hint is en-US', () => {
    const parsed = parsePrice('$150.00', undefined, 'en-US');
    expect(parsed).not.toBeNull();
    expect(parsed?.price).toBe(150.00);
    expect(parsed?.currency).toBe('USD');
  });

  it('should fallback to USD and log warning when locale hint does not match any ambiguous symbol countries', () => {
    const parsed = parsePrice('$150.00', undefined, 'fr-FR');
    expect(parsed).not.toBeNull();
    expect(parsed?.price).toBe(150.00);
    expect(parsed?.currency).toBe('AUD'); // first in mocked globalCurrencies array is AUD
  });

  it('should resolve ambiguous symbol ¥ to CNY when locale hint is zh-CN', () => {
    const parsed = parsePrice('¥150.00', undefined, 'zh-CN');
    expect(parsed).not.toBeNull();
    expect(parsed?.price).toBe(150.00);
    expect(parsed?.currency).toBe('CNY');
  });

  it('should resolve ambiguous symbol ¥ to JPY when locale hint is ja-JP', () => {
    const parsed = parsePrice('¥150.00', undefined, 'ja-JP');
    expect(parsed).not.toBeNull();
    expect(parsed?.price).toBe(150.00);
    expect(parsed?.currency).toBe('JPY');
  });

  describe('Issue #285: Unseparated 4-digit prices', () => {
    it('should extract 4-digit unseparated prices with currency symbol without truncation', () => {
      const p1 = parsePrice('$5799', 'AUD', 'en-AU');
      expect(p1).not.toBeNull();
      expect(p1?.price).toBe(5799);
      expect(p1?.currency).toBe('AUD');

      const p2 = parsePrice('$1000', 'USD', 'en-US');
      expect(p2).not.toBeNull();
      expect(p2?.price).toBe(1000);

      const p3 = parsePrice('$1299', 'AUD', 'en-AU');
      expect(p3).not.toBeNull();
      expect(p3?.price).toBe(1299);
    });

    it('should extract 4-digit unseparated prices with decimals without truncation', () => {
      const p1 = parsePrice('$5799.00', 'AUD', 'en-AU');
      expect(p1).not.toBeNull();
      expect(p1?.price).toBe(5799);

      const p2 = parsePrice('$5799.99', 'AUD', 'en-AU');
      expect(p2).not.toBeNull();
      expect(p2?.price).toBe(5799.99);

      const p3 = parsePrice('€1234,56', 'EUR', 'de-DE');
      expect(p3).not.toBeNull();
      expect(p3?.price).toBe(1234.56);
    });

    it('should extract 4-digit prices with prefix or suffix currency codes', () => {
      const p1 = parsePrice('AUD $5799', undefined, 'en-AU');
      expect(p1?.price).toBe(5799);
      expect(p1?.currency).toBe('AUD');

      const p2 = parsePrice('CHF 5799', undefined, 'de-CH');
      expect(p2?.price).toBe(5799);
      expect(p2?.currency).toBe('CHF');

      const p3 = parsePrice('Fr. 1299.50', undefined, 'de-CH');
      expect(p3?.price).toBe(1299.50);
      expect(p3?.currency).toBe('CHF');

      const p4 = parsePrice('5799 USD', undefined, 'en-US');
      expect(p4?.price).toBe(5799);
      expect(p4?.currency).toBe('USD');
    });

    it('should extract 4-digit prices embedded in surrounding text', () => {
      const p1 = parsePrice('Now $5799 in stock', 'AUD', 'en-AU');
      expect(p1?.price).toBe(5799);

      const p2 = parsePrice('Special offer $5799.99 today', 'AUD', 'en-AU');
      expect(p2?.price).toBe(5799.99);
    });

    it('should extract plain 4-digit numbers without currency symbol', () => {
      const p1 = parsePrice('5799', 'AUD', 'en-AU');
      expect(p1?.price).toBe(5799);

      const p2 = parsePrice('5799.99', 'AUD', 'en-AU');
      expect(p2?.price).toBe(5799.99);
    });

    describe('Multi-currency and multi-locale verification', () => {
      it('should parse British Pound (GBP) 4-digit prices correctly in en-GB', () => {
        expect(parsePrice('£1499', undefined, 'en-GB')?.price).toBe(1499);
        expect(parsePrice('£1499', undefined, 'en-GB')?.currency).toBe('GBP');
        expect(parsePrice('£5799.99', undefined, 'en-GB')?.price).toBe(5799.99);
        expect(parsePrice('1499 GBP', undefined, 'en-GB')?.price).toBe(1499);
        expect(parsePrice('GBP 1499.50', undefined, 'en-GB')?.price).toBe(1499.50);
      });

      it('should parse Euro (EUR) 4-digit prices across German and French formats', () => {
        // German format: dot thousand separator or comma decimal
        expect(parsePrice('€5799', undefined, 'de-DE')?.price).toBe(5799);
        expect(parsePrice('€5799', undefined, 'de-DE')?.currency).toBe('EUR');
        expect(parsePrice('€5799,00', undefined, 'de-DE')?.price).toBe(5799);
        expect(parsePrice('€1.234,56', undefined, 'de-DE')?.price).toBe(1234.56);
        expect(parsePrice('5799 EUR', undefined, 'de-DE')?.price).toBe(5799);

        // French format: space thousand separator or comma decimal
        expect(parsePrice('5799,00 €', 'EUR', 'fr-FR')?.price).toBe(5799);
        expect(parsePrice('1 234,56 €', 'EUR', 'fr-FR')?.price).toBe(1234.56);
      });

      it('should parse Japanese Yen (JPY) 4-digit prices in ja-JP', () => {
        expect(parsePrice('¥5799', undefined, 'ja-JP')?.price).toBe(5799);
        expect(parsePrice('¥5799', undefined, 'ja-JP')?.currency).toBe('JPY');
        expect(parsePrice('¥10000', undefined, 'ja-JP')?.price).toBe(10000);
        expect(parsePrice('JPY 5799', undefined, 'ja-JP')?.price).toBe(5799);
        expect(parsePrice('5799 JPY', undefined, 'ja-JP')?.price).toBe(5799);
      });

      it('should parse Chinese Yuan (CNY) 4-digit prices in zh-CN', () => {
        expect(parsePrice('¥5799', undefined, 'zh-CN')?.price).toBe(5799);
        expect(parsePrice('¥5799', undefined, 'zh-CN')?.currency).toBe('CNY');
        expect(parsePrice('¥1299.00', undefined, 'zh-CN')?.price).toBe(1299);
      });

      it('should parse Indian Rupee (INR) 4-digit prices in hi-IN', () => {
        expect(parsePrice('₹5799', undefined, 'hi-IN')?.price).toBe(5799);
        expect(parsePrice('₹5799', undefined, 'hi-IN')?.currency).toBe('INR');
        expect(parsePrice('₹1499.00', undefined, 'hi-IN')?.price).toBe(1499);
        expect(parsePrice('INR 5799', undefined, 'hi-IN')?.price).toBe(5799);
      });

      it('should parse Canadian Dollar (CAD) 4-digit prices in en-CA', () => {
        expect(parsePrice('CAD $1499', undefined, 'en-CA')?.price).toBe(1499);
        expect(parsePrice('CAD $1499', undefined, 'en-CA')?.currency).toBe('CAD');
        expect(parsePrice('CAD 1499.99', undefined, 'en-CA')?.price).toBe(1499.99);
        expect(parsePrice('1499 CAD', undefined, 'en-CA')?.price).toBe(1499);
      });

      it('should parse Swiss Franc (CHF) with apostrophe thousands separator in de-CH', () => {
        expect(parsePrice("CHF 1'234.50", undefined, 'de-CH')?.price).toBe(1234.50);
        expect(parsePrice("CHF 1'234.50", undefined, 'de-CH')?.currency).toBe('CHF');
        expect(parsePrice("1'234.50 CHF", undefined, 'de-CH')?.price).toBe(1234.50);
        expect(parsePrice("Fr. 5'799.00", undefined, 'de-CH')?.price).toBe(5799);
      });

      it('should parse New Zealand Dollar (NZD), Singapore Dollar (SGD), and Hong Kong Dollar (HKD)', () => {
        expect(parsePrice('NZD $1499', undefined, 'en-NZ')?.price).toBe(1499);
        expect(parsePrice('NZD $1499', undefined, 'en-NZ')?.currency).toBe('NZD');

        expect(parsePrice('SGD $1499', undefined, 'en-SG')?.price).toBe(1499);
        expect(parsePrice('SGD $1499', undefined, 'en-SG')?.currency).toBe('SGD');

        expect(parsePrice('HKD $1499', undefined, 'zh-HK')?.price).toBe(1499);
        expect(parsePrice('HKD $1499', undefined, 'zh-HK')?.currency).toBe('HKD');
      });

      it('should extract multiple 4-digit prices from raw HTML via extractPricesFromText', () => {
        const html = `
          <div class="pricing">
            <span class="original-price">Was $6499.00</span>
            <span class="sale-price">Now AUD $5799</span>
            <span class="member-price">Or pay $1000 deposit</span>
          </div>
        `;
        const prices = extractPricesFromText(html, 'AUD', 'en-AU');
        expect(prices.map(p => p.price)).toContain(6499);
        expect(prices.map(p => p.price)).toContain(5799);
        expect(prices.map(p => p.price)).toContain(1000);
      });
    });
  });

  describe('normalizePrice Fallback Unit Tests', () => {
    it('should fall back to smart parsing for European formats when locale is invalid', () => {
      expect(normalizePrice('123.456,78', 'invalid-locale')).toBe(123456.78);
      expect(normalizePrice('123,45', 'invalid-locale')).toBe(123.45);
      expect(normalizePrice('1,234', 'invalid-locale')).toBe(1234);
      expect(normalizePrice('1,234.56', 'invalid-locale')).toBe(1234.56);
    });

    it('should fall back to smart parsing when the input separators differ from the locale', () => {
      expect(normalizePrice('123.456,78', 'fr-FR')).toBe(123456.78);
    });
  });

  describe('Fractional precision beyond two digits (#285)', () => {
    // Capping the pattern's fraction group at two digits made it unmatchable
    // when a third decimal followed: the group backtracked to empty, the
    // trailing (?!\d) was satisfied by the separator, and the value was
    // floored. Nothing in the suite covered a 3+ decimal input, so the
    // regression was invisible.
    it('keeps the full fractional part of a unit price', () => {
      expect(parsePrice('$1.4599')?.price).toBeCloseTo(1.46, 2);
      expect(parsePrice('$2.5999')?.price).toBeCloseTo(2.6, 2);
      expect(parsePrice('$8.9999')?.price).toBeCloseTo(9, 2);
    });

    it('does not floor a four-decimal price to whole units', () => {
      expect(parsePrice('$1,299.9900')?.price).toBeCloseTo(1299.99, 2);
      expect(parsePrice("CHF 1'299.9900")?.price).toBeCloseTo(1299.99, 2);
    });

    it('handles a 3-decimal price embedded in surrounding copy', () => {
      expect(parsePrice('$1.4599 per litre')?.price).toBeCloseTo(1.46, 2);
    });

    it('still parses the ordinary two-decimal and whole cases unchanged', () => {
      expect(parsePrice('$29.99')?.price).toBe(29.99);
      expect(parsePrice('$1,299.99')?.price).toBe(1299.99);
      expect(parsePrice('$1299')?.price).toBe(1299);
      expect(parsePrice('$0.50')?.price).toBe(0.5);
    });
  });

  describe('Indian lakh and crore grouping (#323)', () => {
    // The pattern assumed every grouping separator is followed by exactly three
    // digits. Indian numbering groups the last three and then in twos, so the
    // repeating group failed immediately and the optional fraction group
    // swallowed the first separator instead: `1,29,999` captured as `1,29`.
    //
    // The old answer depended on the surrounding text, which is how a 1000x
    // error went unnoticed -- the same figure parsed as 1.29, 29999, 30 or
    // 34.57 depending on whether a symbol, a currency code or trailing copy
    // followed it.
    it('parses lakh-grouped prices at full value', () => {
      expect(parsePrice('₹1,29,999', 'INR', 'hi-IN')?.price).toBe(129999);
      expect(parsePrice('₹12,34,567', 'INR', 'hi-IN')?.price).toBe(1234567);
      expect(parsePrice('₹1,00,000', 'INR', 'hi-IN')?.price).toBe(100000);
      expect(parsePrice('₹10,00,000', 'INR', 'hi-IN')?.price).toBe(1000000);
      expect(parsePrice('₹1,00,00,000', 'INR', 'hi-IN')?.price).toBe(10000000);
    });

    it('keeps the fraction on a lakh-grouped price', () => {
      expect(parsePrice('₹1,29,999.50', 'INR', 'hi-IN')?.price).toBe(129999.5);
      expect(parsePrice('₹12,34,567.89', 'INR', 'hi-IN')?.price).toBe(1234567.89);
    });

    it('gives the same answer whatever surrounds the figure', () => {
      const forms = [
        '1,29,999',
        '₹1,29,999',
        'INR 1,29,999',
        '1,29,999 INR',
        'Now ₹1,29,999 in stock',
        '₹1,29,999 per unit',
      ];
      for (const form of forms) {
        expect(parsePrice(form, 'INR', 'hi-IN')?.price, form).toBe(129999);
      }
    });

    it('still parses regular three-digit grouping, which lakh must not shadow', () => {
      expect(parsePrice('₹99,999', 'INR', 'hi-IN')?.price).toBe(99999);
      expect(parsePrice('$100,000', 'USD', 'en-US')?.price).toBe(100000);
      expect(parsePrice('$1,000,000', 'USD', 'en-US')?.price).toBe(1000000);
      expect(parsePrice('$1,234.56', 'USD', 'en-US')?.price).toBe(1234.56);
      expect(parsePrice('€1.234,56', 'EUR', 'de-DE')?.price).toBe(1234.56);
      expect(parsePrice("CHF 12'345'678.90", 'CHF', 'de-CH')?.price).toBe(12345678.9);
      expect(parsePrice('1 234,56 EUR', 'EUR', 'fr-FR')?.price).toBe(1234.56);
    });

    it('leaves a malformed western figure reading as it did before', () => {
      // Comma-only by design: the Indian alternative must not change how
      // `1.23.456` or `1,23,45` are read.
      expect(parsePrice('$1.23.456', 'USD', 'en-US')?.price).toBe(1.23);
      expect(parsePrice('$1,23,45', 'USD', 'en-US')?.price).toBe(1.23);
    });
  });

  describe('Fr. resolves to CHF, not a bogus FR. code (#285)', () => {
    it('maps the Swiss franc prefix to an ISO currency code', () => {
      expect(parsePrice("Fr. 1'299.00")?.currency).toBe('CHF');
    });
  });

  // #286 covered 2 and 3+ fraction digits, nothing covered 1, and the
  // separator's *role* was never tested as a matrix -- which is how a 10x
  // error survived in the most load-bearing function in the pipeline.
  describe('Separator role assignment (#294, #293)', () => {
    const LOCALES = [undefined, 'en-US', 'de-DE', 'fr-FR', 'de-CH', 'en_AU', 'invalid-locale'];

    describe('a fraction is a fraction at every length (#294)', () => {
      // The old rule read a lone comma as a decimal point only when exactly
      // two digits followed. One digit multiplied the price by ten, three by a
      // thousand, four by ten thousand -- in every locale that groups with a
      // comma, which is most of them.
      const CASES: Array<[string, number]> = [
        ['1299,5', 1299.5],
        ['1299,50', 1299.5],
        ['1299,500', 1299.5],
        ['1299,5000', 1299.5],
        ['1299.5', 1299.5],
        ['1299.50', 1299.5],
        ['1299.500', 1299.5],
        ['1299.5000', 1299.5],
      ];

      for (const [input, expected] of CASES) {
        it(`reads ${input} as ${expected} under every locale hint`, () => {
          for (const locale of LOCALES) {
            expect(normalizePrice(input, locale), `locale=${locale}`).toBe(expected);
          }
        });
      }

      it('does not multiply a one-digit fraction by ten', () => {
        // The exact figures from the issue.
        expect(normalizePrice('1299,5', 'en-US')).toBe(1299.5);
        expect(normalizePrice('1299,5', 'en-US')).not.toBe(12995);
      });

      it('holds for small values, where a 10x error is still a 10x error', () => {
        for (const locale of LOCALES) {
          expect(normalizePrice('0,5', locale), `locale=${locale}`).toBe(0.5);
          expect(normalizePrice('1,5', locale), `locale=${locale}`).toBe(1.5);
          expect(normalizePrice('12,5', locale), `locale=${locale}`).toBe(12.5);
          expect(normalizePrice('123,5', locale), `locale=${locale}`).toBe(123.5);
        }
      });
    });

    describe('locale-independent readings', () => {
      it('takes the rightmost of two separator kinds as the decimal point', () => {
        for (const locale of LOCALES) {
          expect(normalizePrice('1.234,56', locale), `locale=${locale}`).toBe(1234.56);
          expect(normalizePrice('1,234.56', locale), `locale=${locale}`).toBe(1234.56);
        }
      });

      it('treats a repeated separator as grouping', () => {
        // parseFloat used to be handed these untouched and stopped at the
        // second separator, reading a million as 1.23.
        for (const locale of LOCALES) {
          expect(normalizePrice('1.234.567', locale), `locale=${locale}`).toBe(1234567);
          expect(normalizePrice('1,234,567', locale), `locale=${locale}`).toBe(1234567);
          // Indian lakh grouping is irregular but still unambiguous.
          expect(normalizePrice('1,23,456', locale), `locale=${locale}`).toBe(123456);
        }
      });

      it('strips separators that cannot be decimal points', () => {
        for (const locale of LOCALES) {
          expect(normalizePrice("1'234.50", locale), `locale=${locale}`).toBe(1234.5);
          expect(normalizePrice("1'234,50", locale), `locale=${locale}`).toBe(1234.5);
          expect(normalizePrice('1 234,56', locale), `locale=${locale}`).toBe(1234.56);
          expect(normalizePrice('1 234.56', locale), `locale=${locale}`).toBe(1234.56);
        }
      });
    });

    describe('de-CH no longer truncates at the comma', () => {
      // de-CH groups with an apostrophe, so neither `groupSep === ','` guard
      // could fire; the comma reached parseFloat unconverted and every
      // comma-decimal price silently lost its fraction. Any locale whose
      // grouping separator is neither '.' nor ',' was affected.
      it('keeps the fraction of a comma-decimal price', () => {
        expect(normalizePrice('1299,50', 'de-CH')).toBe(1299.5);
        expect(normalizePrice('0,50', 'de-CH')).toBe(0.5);
        expect(normalizePrice('1,45', 'de-CH')).toBe(1.45);
        expect(normalizePrice("1'299,50", 'de-CH')).toBe(1299.5);
      });

      it('still reads the apostrophe-grouped Swiss format', () => {
        expect(normalizePrice("1'299.50", 'de-CH')).toBe(1299.5);
        expect(normalizePrice("12'345'678.90", 'de-CH')).toBe(12345678.9);
      });
    });

    describe('the ambiguous shape is decided by the locale, and only then', () => {
      // A single separator with exactly three digits after it and a valid lead
      // group fits both readings. Nothing but a locale can settle it, and the
      // two answers are 1000x apart.
      it('reads a lone period per the locale', () => {
        expect(normalizePrice('1.299', 'de-DE')).toBe(1299);
        expect(normalizePrice('1.299', 'fr-FR')).toBe(1299);
        expect(normalizePrice('1.299', 'en-US')).toBe(1.3);
        expect(normalizePrice('1.299', 'de-CH')).toBe(1.3);
      });

      it('reads a lone comma per the locale', () => {
        expect(normalizePrice('1,299', 'en-US')).toBe(1299);
        expect(normalizePrice('1,299', 'de-CH')).toBe(1299);
        expect(normalizePrice('1,299', 'de-DE')).toBe(1.3);
      });

      it('defaults to period-decimal when there is no signal at all', () => {
        // Unchanged behaviour, asserted so a future change to it is deliberate.
        expect(normalizePrice('1.299', undefined)).toBe(1.3);
        expect(normalizePrice('1,299', undefined)).toBe(1299);
        expect(normalizePrice('1,234', 'invalid-locale')).toBe(1234);
      });

      it('normalises an underscored locale from the database', () => {
        // zh_Hans_MO needs every underscore replaced, not just the first.
        expect(normalizePrice('1.299', 'de_DE')).toBe(1299);
        expect(normalizePrice('1,299', 'en_AU')).toBe(1299);
      });
    });

    describe('currency_hint disambiguates when no locale is available (#293)', () => {
      it('derives a decimal separator from a comma-decimal currency', () => {
        expect(normalizePrice('1.299', undefined, 'EUR')).toBe(1299);
        expect(normalizePrice('1,299', undefined, 'EUR')).toBe(1.3);
      });

      it('derives a decimal separator from a period-decimal currency', () => {
        expect(normalizePrice('1,299', undefined, 'USD')).toBe(1299);
        expect(normalizePrice('1.299', undefined, 'USD')).toBe(1.3);
        expect(normalizePrice('1.299', undefined, 'CHF')).toBe(1.3);
        expect(normalizePrice('1.299', undefined, 'JPY')).toBe(1.3);
      });

      it('lets an explicit locale hint win over the currency', () => {
        expect(normalizePrice('1.299', 'en-US', 'EUR')).toBe(1.3);
        expect(normalizePrice('1,299', 'de-DE', 'USD')).toBe(1.3);
      });

      it('ignores an unusable locale hint in favour of the currency', () => {
        expect(normalizePrice('1.299', 'invalid-locale', 'EUR')).toBe(1299);
      });

      it('tolerates an unknown or empty currency', () => {
        expect(normalizePrice('1.299', undefined, 'XYZ')).toBe(1.3);
        expect(normalizePrice('1.299', undefined, '')).toBe(1.3);
        expect(normalizePrice('1.299', undefined, ' eur ')).toBe(1299);
      });

      it('reaches normalizePrice through parsePrice', () => {
        expect(parsePrice('1.299 EUR', 'EUR')?.price).toBe(1299);
        expect(parsePrice('$1,299', 'USD')?.price).toBe(1299);
      });
    });

    describe('inputs that must stay null or unchanged', () => {
      it('returns null for text with no digits', () => {
        expect(normalizePrice('')).toBeNull();
        expect(normalizePrice('Out of stock')).toBeNull();
        expect(normalizePrice('.,.')).toBeNull();
      });

      it('leaves separator-free numbers alone', () => {
        for (const locale of LOCALES) {
          expect(normalizePrice('1299', locale), `locale=${locale}`).toBe(1299);
          expect(normalizePrice('0', locale), `locale=${locale}`).toBe(0);
        }
      });
    });
  });

  describe('JSON-LD honours the retailer locale (#293)', () => {
    const html = (price: string) => `
      <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Product",
       "offers":{"@type":"Offer","price":"${price}","priceCurrency":"EUR"}}
      </script>
    `;

    it('reads a German thousands separator as a thousands separator', () => {
      // The locale hint used to be hardcoded undefined at this call site, so a
      // non-compliant German feed always came back a thousandth of its price.
      const $ = cheerio.load(html('1.299'));
      expect(extractJsonLdCandidates($, 'EUR', 'price', 'de-DE')[0].price).toBe(1299);
    });

    it('still reads a schema.org-compliant decimal point', () => {
      const $ = cheerio.load(html('1299.50'));
      expect(extractJsonLdCandidates($, 'EUR', 'price', 'de-DE')[0].price).toBe(1299.5);
    });

    it('falls back to the currency when no locale reaches it', () => {
      const $ = cheerio.load(html('1.299'));
      expect(extractJsonLdCandidates($, 'EUR', 'price')[0].price).toBe(1299);
    });

    it('is unchanged for a period-decimal retailer', () => {
      const $ = cheerio.load(html('1299.50'));
      expect(extractJsonLdCandidates($, 'USD', 'price', 'en-US')[0].price).toBe(1299.5);
    });
  });
});
