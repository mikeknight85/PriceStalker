import { CheerioAPI } from 'cheerio';
import { PriceCandidate } from '../../../types/scraper';
import { parsePrice } from '../../../utils/scraping/priceParser';
import { CURRENCY_MAP } from '../../../utils/scraping/price/constants';

/**
 * Extracts multiple string matches from HTML using regex patterns.
 */
export function extractByRegex(html: string, patterns: string[]): string[] {
  const results: string[] = [];
  for (const pattern of patterns) {
    try {
      let finalPattern = pattern;
      let flags = 'g';
      if (pattern.startsWith('~') && pattern.endsWith('~')) {
        finalPattern = pattern.substring(1, pattern.length - 1);
      }
      const regex = new RegExp(finalPattern, flags);
      let match;
      while ((match = regex.exec(html)) !== null) {
        results.push(match[1] || match[0]);
      }
    } catch (e) {}
  }
  return results;
}

/**
 * Extracts price candidates from JSON-LD metadata.
 */
export function extractJsonLdCandidates(
  $: CheerioAPI,
  currencyHint?: string,
  jsonLdPriceKey: string = 'price',
  localeHint?: string
): PriceCandidate[] {
  const candidates: PriceCandidate[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).html() || '');
      const findData = (obj: any) => {
        if (!obj || typeof obj !== 'object') return;

        // Check if the current object itself represents a Price / Offer
        const isOffer = obj.price !== undefined || obj.lowPrice !== undefined || obj[jsonLdPriceKey] !== undefined;
        if (isOffer) {
          const val = obj[jsonLdPriceKey] || obj.price || obj.lowPrice;
          if (val) {
            // No fabricated fallback: an unresolvable currency stays '' so the
            // candidate is routed through manual currency review downstream.
            let currency = obj.priceCurrency || currencyHint || '';
            if (currency === "$") {
              currency = currencyHint || '';
            } else {
              currency = CURRENCY_MAP[currency] || currency;
            }
            
            // The retailer's locale is passed through rather than left
            // undefined (issue #293). schema.org requires a dot decimal point
            // and no readability separators, but non-compliant markup is
            // common, and hardcoding `undefined` here meant a German site
            // emitting "1.299" was always read as 1.30 -- a 1000x error in the
            // direction that fires a price-drop alert.
            const p = parsePrice(String(val), currency, localeHint);
            if (p && p.price > 0) {
              candidates.push({ 
                price: p.price, 
                currency, 
                method: 'json-ld', 
                confidence: 0.95 
              });
            }
          }
        }

        // Check if it has priceSpecification
        if (obj.priceSpecification) {
          const specs = Array.isArray(obj.priceSpecification) ? obj.priceSpecification : [obj.priceSpecification];
          for (const spec of specs) {
            const specVal = spec[jsonLdPriceKey] || spec.price;
            if (specVal) {
              let currency = spec.priceCurrency || obj.priceCurrency || currencyHint || '';
              if (currency === "$") {
                currency = currencyHint || '';
              } else {
                currency = CURRENCY_MAP[currency] || currency;
              }
              
              const isMember = !!spec.validForMemberTier;
              const method = isMember ? 'member-price' : 'json-ld';
              
              const p = parsePrice(String(specVal), currency, localeHint);
              if (p && p.price > 0) {
                candidates.push({
                  price: p.price,
                  currency,
                  method,
                  confidence: 0.95
                });
              }
            }
          }
        }

        // Recurse into all child properties
        if (Array.isArray(obj)) {
          obj.forEach(findData);
        } else {
          for (const key of Object.keys(obj)) {
            if (key !== 'offers' && key !== 'priceSpecification') {
              findData(obj[key]);
            } else if (key === 'offers') {
              const offers = Array.isArray(obj.offers) ? obj.offers : [obj.offers];
              offers.forEach(findData);
            }
          }
        }
      };
      if (Array.isArray(data)) data.forEach(findData); else findData(data);
    } catch (e) {}
  });

  // Deduplicated before returning (issue #169). A @graph that cross-references
  // by @id, or nests priceSpecification inside offers, yields the same figure
  // several times from one document. Consensus weighs candidates, so the same
  // price arriving three times counts as three sources agreeing when it is one
  // source repeated -- which is exactly the corroboration the guardrails rely
  // on being real.
  const seen = new Set<string>();
  return candidates.filter(c => {
    const key = `${c.price}|${c.currency}|${c.method}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
