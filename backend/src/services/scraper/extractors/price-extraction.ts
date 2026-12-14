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

function normalizeJsonLdCurrency(raw: any, fallback?: string): string {
  let currency = raw || fallback || '';
  if (currency === '$') {
    currency = fallback || '';
  } else {
    currency = CURRENCY_MAP[currency] || currency;
  }
  return currency;
}

function isProductNode(obj: any): boolean {
  const t = obj?.['@type'];
  if (Array.isArray(t)) return t.includes('Product');
  return t === 'Product';
}

function formatJsonLdContext(raw: string): string | undefined {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return undefined;
  return normalized.length > 80 ? normalized.substring(0, 80).trimEnd() : normalized;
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
  const MAX_DEPTH = 64;

  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).html() || '');
      const findData = (
        obj: any,
        depth = 0,
        inheritedCurrency?: string,
        parentProductName?: string,
        isMultiOfferList = false
      ) => {
        if (!obj || typeof obj !== 'object' || depth > MAX_DEPTH) return;

        if (Array.isArray(obj)) {
          obj.forEach(item => findData(item, depth + 1, inheritedCurrency, parentProductName, isMultiOfferList));
          return;
        }

        const resolvedCurrency = normalizeJsonLdCurrency(obj.priceCurrency, inheritedCurrency || currencyHint);
        const productName =
          isProductNode(obj) && typeof obj.name === 'string' && obj.name.trim()
            ? obj.name.trim()
            : parentProductName;

        // Walk child offers first so specific Offer names/SKUs take precedence
        // over synthetic AggregateOffer range labels during deduplication.
        if (obj.offers !== undefined) {
          const offers = Array.isArray(obj.offers) ? obj.offers : [obj.offers];
          const multiOffers = offers.length > 1;
          for (const offer of offers) {
            findData(offer, depth + 1, resolvedCurrency, productName, multiOffers);
          }
        }

        const hasCustomKey = jsonLdPriceKey !== 'price' && obj[jsonLdPriceKey] !== undefined;
        const hasSinglePrice = obj.price !== undefined;
        const hasRangePrice = obj.lowPrice !== undefined || obj.highPrice !== undefined;

        if (hasCustomKey || hasSinglePrice) {
          const val = hasCustomKey ? obj[jsonLdPriceKey] : obj.price;
          if (val !== undefined && val !== null && val !== '') {
            const p = parsePrice(String(val), resolvedCurrency, localeHint);
            if (p && p.price > 0) {
              let context: string | undefined;
              if (!isProductNode(obj) && typeof obj.name === 'string') {
                const offerName = obj.name.trim();
                if (offerName && (!productName || offerName.toLowerCase() !== productName.toLowerCase())) {
                  context = formatJsonLdContext(offerName);
                }
              }
              if (!context && isMultiOfferList && (typeof obj.sku === 'string' || typeof obj.sku === 'number')) {
                const sku = String(obj.sku).trim();
                if (sku) {
                  context = formatJsonLdContext(`SKU: ${sku}`);
                }
              }

              candidates.push({
                price: p.price,
                currency: resolvedCurrency,
                method: 'json-ld',
                confidence: 0.95,
                ...(context ? { context } : {}),
              });
            }
          }
        } else if (hasRangePrice) {
          const lowP =
            obj.lowPrice !== undefined && obj.lowPrice !== null && obj.lowPrice !== ''
              ? parsePrice(String(obj.lowPrice), resolvedCurrency, localeHint)
              : null;
          const highP =
            obj.highPrice !== undefined && obj.highPrice !== null && obj.highPrice !== ''
              ? parsePrice(String(obj.highPrice), resolvedCurrency, localeHint)
              : null;

          const validLow = lowP && lowP.price > 0 ? lowP : null;
          const validHigh = highP && highP.price > 0 ? highP : null;

          if (validLow && validHigh && validHigh.price > validLow.price) {
            candidates.push({
              price: validLow.price,
              currency: resolvedCurrency,
              method: 'json-ld',
              confidence: 0.95,
              context: 'Base / starting option',
            });
            candidates.push({
              price: validHigh.price,
              currency: resolvedCurrency,
              method: 'json-ld',
              confidence: 0.95,
              context: 'Upgraded / top option',
            });
          } else if (validLow) {
            candidates.push({
              price: validLow.price,
              currency: resolvedCurrency,
              method: 'json-ld',
              confidence: 0.95,
            });
          } else if (validHigh) {
            candidates.push({
              price: validHigh.price,
              currency: resolvedCurrency,
              method: 'json-ld',
              confidence: 0.95,
            });
          }
        }

        // Check if it has priceSpecification
        if (obj.priceSpecification) {
          const specs = Array.isArray(obj.priceSpecification) ? obj.priceSpecification : [obj.priceSpecification];
          for (const spec of specs) {
            if (!spec || typeof spec !== 'object') continue;
            const specVal = spec[jsonLdPriceKey] || spec.price;
            if (specVal) {
              const specCurrency = normalizeJsonLdCurrency(spec.priceCurrency, resolvedCurrency);
              const isMember = !!spec.validForMemberTier;
              const method = isMember ? 'member-price' : 'json-ld';

              const p = parsePrice(String(specVal), specCurrency, localeHint);
              if (p && p.price > 0) {
                candidates.push({
                  price: p.price,
                  currency: specCurrency,
                  method,
                  confidence: 0.95,
                });
              }
            }
          }
        }

        // Recurse into remaining child properties
        for (const key of Object.keys(obj)) {
          if (key !== 'offers' && key !== 'priceSpecification') {
            findData(obj[key], depth + 1, resolvedCurrency, productName, false);
          }
        }
      };
      findData(data);
    } catch (e) {}
  });

  // Deduplicated before returning (issue #169). A @graph that cross-references
  // by @id, or nests priceSpecification inside offers, yields the same figure
  // several times from one document. Consensus weighs candidates, so the same
  // price arriving three times counts as three sources agreeing when it is one
  // source repeated -- which is exactly the corroboration the guardrails rely
  // on being real.
  // Preserve insertion order and keep richer context if a duplicate carries one.
  const deduped = new Map<string, PriceCandidate>();
  for (const c of candidates) {
    const key = `${c.price}|${c.currency}|${c.method}`;
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, c);
    } else if (!existing.context && c.context) {
      existing.context = c.context;
    }
  }
  return Array.from(deduped.values());
}
