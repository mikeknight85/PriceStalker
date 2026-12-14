import { CheerioAPI } from 'cheerio';
import { ExtractionMethod, PriceCandidate } from '../../../types/scraper';
import { parsePrice } from '../../../utils/scraping/priceParser';
import { CURRENCY_MAP } from '../../../utils/scraping/price/constants';
import {
  IGNORED_SCHEMA_KEYS,
  JSONLD_MAX_DEPTH,
  hasSchemaType,
  isIgnoredSchemaNode,
  normalizeSchemaTypeToken,
  parseJsonLdScripts,
  resolveJsonLdPathWithParent,
} from './jsonld-utils';

const ORIGINAL_PRICE_TYPES: ReadonlySet<string> = new Set([
  'strikethroughprice',
  'listprice',
  'srp',
  'msrp',
]);

const SKIPPED_PRICE_TYPES: ReadonlySet<string> = new Set([
  'downpayment',
  'invoiceprice',
]);

const SINGLE_UNIT_CODES: ReadonlySet<string> = new Set([
  'c62',
  'h87',
  'ea',
  'each',
  'pc',
  'pcs',
  'piece',
  'pieces',
  'unit',
  'units',
  '1',
]);

function isUnitRateReferenceQuantity(refQty: unknown): boolean {
  if (refQty === undefined || refQty === null) return false;
  if (typeof refQty !== 'object' || Array.isArray(refQty)) return true;

  const rec = refQty as Record<string, unknown>;
  if (Number(rec.value) !== 1) return true;

  const unitCode = typeof rec.unitCode === 'string' ? rec.unitCode.trim().toLowerCase() : '';
  const unitText = typeof rec.unitText === 'string' ? rec.unitText.trim().toLowerCase() : '';
  if (unitCode && !SINGLE_UNIT_CODES.has(unitCode)) return true;
  if (unitText && !SINGLE_UNIT_CODES.has(unitText)) return true;

  return false;
}

function normalizeJsonLdCurrency(raw: unknown, fallback?: string): string {
  let currency = typeof raw === 'string' && raw.trim() ? raw.trim() : (fallback || '');
  if (currency === '$') {
    currency = fallback || '';
  } else {
    currency = CURRENCY_MAP[currency] || currency;
  }
  return currency;
}

function isScalarPriceValue(val: unknown): val is string | number {
  if (typeof val === 'string') return val.trim().length > 0;
  return typeof val === 'number' && Number.isFinite(val);
}

function isNonUnitPriceSpecification(spec: Record<string, unknown>, priceTypeToken: string): boolean {
  if (hasSchemaType(spec, 'DeliveryChargeSpecification')) return true;
  if (isUnitRateReferenceQuantity(spec.referenceQuantity)) return true;
  if (spec.billingDuration !== undefined || spec.billingIncrement !== undefined) return true;
  if (SKIPPED_PRICE_TYPES.has(priceTypeToken)) return true;

  if (spec.eligibleQuantity && typeof spec.eligibleQuantity === 'object' && !Array.isArray(spec.eligibleQuantity)) {
    const minVal = Number((spec.eligibleQuantity as Record<string, unknown>).minValue);
    if (Number.isFinite(minVal) && minVal > 1) return true;
  }

  return false;
}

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
  const customCandidates: PriceCandidate[] = [];
  const defaultCandidates: PriceCandidate[] = [];
  const secondaryCandidates: PriceCandidate[] = [];

  const findData = (obj: unknown, depth = 0, inheritedCurrency?: string) => {
    if (!obj || typeof obj !== 'object' || depth > JSONLD_MAX_DEPTH) return;

    if (Array.isArray(obj)) {
      obj.forEach(item => findData(item, depth + 1, inheritedCurrency));
      return;
    }

    const record = obj as Record<string, unknown>;
    if (isIgnoredSchemaNode(record)) return;

    const resolvedCurrency = normalizeJsonLdCurrency(record.priceCurrency, inheritedCurrency || currencyHint);

    // Check custom dot/bracket-path key first when configured, then standard price / lowPrice
    const customHit = jsonLdPriceKey !== 'price'
      ? resolveJsonLdPathWithParent(record, jsonLdPriceKey)
      : { value: undefined, parent: null };
    const hasCustomScalar = isScalarPriceValue(customHit.value);
    const val = hasCustomScalar ? customHit.value : (record.price ?? record.lowPrice);

    if (isScalarPriceValue(val)) {
      // No fabricated fallback: an unresolvable currency stays '' so the
      // candidate is routed through manual currency review downstream.
      const candidateCurrency = hasCustomScalar
        ? normalizeJsonLdCurrency(customHit.parent?.priceCurrency ?? customHit.inheritedCurrency, resolvedCurrency)
        : resolvedCurrency;

      // The retailer's locale is passed through rather than left
      // undefined (issue #293). schema.org requires a dot decimal point
      // and no readability separators, but non-compliant markup is
      // common, and hardcoding `undefined` here meant a German site
      // emitting "1.299" was always read as 1.30 -- a 1000x error in the
      // direction that fires a price-drop alert.
      const p = parsePrice(String(val), candidateCurrency, localeHint);
      if (p && p.price > 0) {
        const target = hasCustomScalar ? customCandidates : defaultCandidates;
        target.push({
          price: p.price,
          currency: candidateCurrency,
          method: 'json-ld',
          confidence: 0.95
        });
      }
    }

    // Check if it has priceSpecification
    if (record.priceSpecification) {
      const specs = Array.isArray(record.priceSpecification)
        ? record.priceSpecification
        : [record.priceSpecification];
      for (const spec of specs) {
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) continue;
        const specRecord = spec as Record<string, unknown>;
        const priceTypeToken = typeof specRecord.priceType === 'string'
          ? normalizeSchemaTypeToken(specRecord.priceType)
          : '';

        if (isNonUnitPriceSpecification(specRecord, priceTypeToken)) continue;

        const specCustomHit = jsonLdPriceKey !== 'price'
          ? resolveJsonLdPathWithParent(specRecord, jsonLdPriceKey)
          : { value: undefined, parent: null };
        const hasSpecCustomScalar = isScalarPriceValue(specCustomHit.value);
        const specVal = hasSpecCustomScalar
          ? specCustomHit.value
          : (specRecord.price ?? specRecord.minPrice);

        if (isScalarPriceValue(specVal)) {
          const specCurrency = normalizeJsonLdCurrency(specRecord.priceCurrency, resolvedCurrency);
          const isMember = Boolean(specRecord.validForMemberTier);
          const isOriginal = ORIGINAL_PRICE_TYPES.has(priceTypeToken);
          const method: ExtractionMethod = isMember
            ? 'member-price'
            : isOriginal
              ? 'original-price'
              : 'json-ld';

          const p = parsePrice(String(specVal), specCurrency, localeHint);
          if (p && p.price > 0) {
            const target = method !== 'json-ld'
              ? secondaryCandidates
              : hasSpecCustomScalar
                ? customCandidates
                : defaultCandidates;
            target.push({
              price: p.price,
              currency: specCurrency,
              method,
              confidence: 0.95
            });
          }
        }
      }
    }

    // Recurse into child properties, skipping noise containers
    for (const key of Object.keys(record)) {
      if (key === 'priceSpecification' || IGNORED_SCHEMA_KEYS.has(key)) continue;
      if (key === 'offers') {
        const offers = Array.isArray(record.offers) ? record.offers : [record.offers];
        offers.forEach(offer => findData(offer, depth + 1, resolvedCurrency));
      } else {
        findData(record[key], depth + 1, resolvedCurrency);
      }
    }
  };

  for (const data of parseJsonLdScripts($)) {
    findData(data);
  }

  const primaryCandidates = customCandidates.length > 0 ? customCandidates : defaultCandidates;
  const candidates = [...primaryCandidates, ...secondaryCandidates];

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
