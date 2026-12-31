import { CheerioAPI } from 'cheerio';
import { ExtractionMethod, PriceCandidate } from '../../../types/scraper';
import { parsePrice } from '../../../utils/scraping/priceParser';
import {
  IGNORED_SCHEMA_KEYS,
  JSONLD_MAX_DEPTH,
  buildJsonLdIdIndex,
  decodeBasicHtmlEntities,
  hasSchemaType,
  isIgnoredSchemaNode,
  normalizeSchemaCurrency,
  normalizeSchemaTypeToken,
  parseJsonLdScripts,
  resolveJsonLdNode,
  resolveJsonLdPathWithParent,
} from './jsonld-utils';
import { selectMatchingVariantItem } from './schema-variant';
import { classifySchemaPriceType, formatSchemaToken } from './schema-price-type';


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

function isScalarPriceValue(val: unknown): val is string | number {
  if (typeof val === 'string') return val.trim().length > 0;
  return typeof val === 'number' && Number.isFinite(val);
}

function parseSchemaDateBoundary(raw: unknown, boundary: 'start' | 'end'): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const iso = boundary === 'start' ? `${trimmed}T00:00:00.000Z` : `${trimmed}T23:59:59.999Z`;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
  }

  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function isPriceSpecInactive(spec: Record<string, unknown>, nowMs: number = Date.now()): boolean {
  const validFromMs = parseSchemaDateBoundary(spec.validFrom, 'start');
  if (validFromMs !== null && nowMs < validFromMs) return true;

  const validThroughMs = parseSchemaDateBoundary(spec.validThrough, 'end');
  if (validThroughMs !== null && nowMs > validThroughMs) return true;

  return false;
}

function extractNodeVariantKeys(
  node: Record<string, unknown>,
  idIndex: ReadonlyMap<string, Record<string, unknown>>
): { url?: string; sku?: string } {
  let url = typeof node.url === 'string' ? node.url : undefined;
  let sku = typeof node.sku === 'string' || typeof node.sku === 'number' ? String(node.sku) : undefined;

  if ((!url || !sku) && node.offers) {
    const firstOfferRaw = Array.isArray(node.offers) ? node.offers[0] : node.offers;
    const firstOffer = resolveJsonLdNode(firstOfferRaw, idIndex);
    if (firstOffer) {
      if (!url && typeof firstOffer.url === 'string') url = firstOffer.url;
      if (!sku && (typeof firstOffer.sku === 'string' || typeof firstOffer.sku === 'number')) {
        sku = String(firstOffer.sku);
      }
    }
  }

  return { url, sku };
}

function collectSkippedVariantNodes(
  roots: unknown[],
  idIndex: ReadonlyMap<string, Record<string, unknown>>,
  targetUrl?: string
): WeakSet<object> {
  const skipped = new WeakSet<object>();
  if (!targetUrl) return skipped;

  const visited = new WeakSet<object>();

  const walk = (node: unknown, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > JSONLD_MAX_DEPTH) return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    const record = resolveJsonLdNode(node, idIndex) || (node as Record<string, unknown>);
    if (isIgnoredSchemaNode(record)) return;

    const markNonMatching = (items: unknown[], extractKeys: (rec: Record<string, unknown>) => { url?: string; sku?: string }) => {
      if (items.length <= 1) return;
      const entries = items
        .map(raw => {
          const resolved = resolveJsonLdNode(raw, idIndex);
          if (!resolved) return null;
          return { raw, resolved, ...extractKeys(resolved) };
        })
        .filter((e): e is { raw: unknown; resolved: Record<string, unknown>; url?: string; sku?: string } => e !== null);

      const matched = selectMatchingVariantItem(entries, targetUrl);
      if (matched) {
        for (const entry of entries) {
          if (entry !== matched) {
            if (entry.raw && typeof entry.raw === 'object') skipped.add(entry.raw);
            skipped.add(entry.resolved);
          }
        }
      }
    };

    if (Array.isArray(record.hasVariant)) {
      markNonMatching(record.hasVariant, rec => extractNodeVariantKeys(rec, idIndex));
    }
    if (Array.isArray(record.offers)) {
      markNonMatching(record.offers, rec => ({
        url: typeof rec.url === 'string' ? rec.url : undefined,
        sku: typeof rec.sku === 'string' || typeof rec.sku === 'number' ? String(rec.sku) : undefined,
      }));
    }

    for (const [key, val] of Object.entries(record)) {
      if (!IGNORED_SCHEMA_KEYS.has(key)) {
        walk(val, depth + 1);
      }
    }
  };

  for (const root of roots) {
    walk(root, 0);
  }

  return skipped;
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
        // A pattern that can match nothing, like ~\d*~, would stay here forever.
        if (match[0] === '') regex.lastIndex++;
      }
    } catch (e) {}
  }
  return results;
}

interface SchemaNodeMeta {
  variantName?: string;
  sku?: string;
  availability?: string;
  seller?: string;
}

function extractNodeMeta(
  record: Record<string, unknown>,
  idIndex: ReadonlyMap<string, Record<string, unknown>>,
  visitedIds: Set<string>,
  inherited?: SchemaNodeMeta,
  isVariantProduct = false
): SchemaNodeMeta {
  const isOfferOrVariant =
    hasSchemaType(record, ['Offer', 'AggregateOffer', 'ProductModel', 'IndividualProduct']) ||
    isVariantProduct;
  const rawName = isOfferOrVariant && typeof record.name === 'string'
    ? decodeBasicHtmlEntities(record.name.trim())
    : '';
  const variantName = rawName
    ? (rawName.length > 50 ? `${rawName.slice(0, 47)}...` : rawName)
    : inherited?.variantName;
  const sku = typeof record.sku === 'string' && record.sku.trim()
    ? decodeBasicHtmlEntities(record.sku.trim())
    : inherited?.sku;
  const availability = formatSchemaToken(record.availability) ?? inherited?.availability;
  const sellerObj = record.seller ? resolveJsonLdNode(record.seller, idIndex, visitedIds) : null;
  const seller = sellerObj && typeof sellerObj.name === 'string' && sellerObj.name.trim()
    ? decodeBasicHtmlEntities(sellerObj.name.trim())
    : inherited?.seller;
  return { variantName, sku, availability, seller };
}

function buildJsonLdContext(
  meta: SchemaNodeMeta,
  method: ExtractionMethod,
  priceType?: string | null
): string | undefined {
  const parts: string[] = [];
  if (meta.variantName) {
    parts.push(meta.variantName);
  } else if (meta.sku) {
    parts.push(`SKU: ${meta.sku}`);
  }
  if (meta.seller) parts.push(meta.seller);
  if (priceType) parts.push(priceType);
  if (meta.availability) parts.push(meta.availability);

  const isReclassified = method !== 'json-ld';
  if (parts.length === 0) {
    return isReclassified ? 'JSON-LD (schema.org)' : undefined;
  }
  const summary = parts.join(' · ');
  return isReclassified ? `${summary} (JSON-LD)` : summary;
}

/**
 * Extracts price candidates from JSON-LD metadata.
 */
export function extractJsonLdCandidates(
  $: CheerioAPI,
  currencyHint?: string,
  jsonLdPriceKey: string = 'price',
  localeHint?: string,
  targetUrl?: string
): PriceCandidate[] {
  const parsedDocs = parseJsonLdScripts($);
  const idIndex = buildJsonLdIdIndex(parsedDocs);
  return collectJsonLdCandidates(
    parsedDocs,
    idIndex,
    collectSkippedVariantNodes(parsedDocs, idIndex, targetUrl),
    currencyHint,
    jsonLdPriceKey,
    localeHint
  );
}

/**
 * The price a shopper pays for one offer, read by the same rules as the page's
 * own price: member, list and unit prices never stand in for it.
 */
export function extractJsonLdNodePrice(
  node: Record<string, unknown>,
  idIndex: ReadonlyMap<string, Record<string, unknown>>,
  currencyHint?: string,
  jsonLdPriceKey: string = 'price',
  localeHint?: string
): { price: number; currency: string } | null {
  const prices = collectJsonLdCandidates([node], idIndex, new WeakSet(), currencyHint, jsonLdPriceKey, localeHint)
    .filter(c => c.method === 'json-ld')
    .sort((a, b) => a.price - b.price);
  return prices.length > 0 ? { price: prices[0].price, currency: prices[0].currency } : null;
}

function collectJsonLdCandidates(
  parsedDocs: unknown[],
  idIndex: ReadonlyMap<string, Record<string, unknown>>,
  skippedVariantNodes: WeakSet<object>,
  currencyHint?: string,
  jsonLdPriceKey: string = 'price',
  localeHint?: string
): PriceCandidate[] {
  const customCandidates: PriceCandidate[] = [];
  const defaultCandidates: PriceCandidate[] = [];
  const secondaryCandidates: PriceCandidate[] = [];

  const findData = (
    obj: unknown,
    depth = 0,
    inheritedCurrency?: string,
    visitedIds: Set<string> = new Set(),
    visitedRefs: Set<object> = new Set(),
    inheritedMeta?: SchemaNodeMeta,
    isVariantProduct = false
  ) => {
    if (!obj || typeof obj !== 'object' || depth > JSONLD_MAX_DEPTH) return;

    if (Array.isArray(obj)) {
      obj.forEach((item) =>
        findData(item, depth + 1, inheritedCurrency, visitedIds, visitedRefs, inheritedMeta, isVariantProduct)
      );
      return;
    }

    if (visitedRefs.has(obj) || skippedVariantNodes.has(obj)) return;

    const record = resolveJsonLdNode(obj, idIndex, visitedIds);
    if (!record || visitedRefs.has(record) || skippedVariantNodes.has(record)) return;
    if (isIgnoredSchemaNode(record)) return;

    const nodeId = typeof record['@id'] === 'string' ? record['@id'].trim() : '';
    if (nodeId && visitedIds.has(nodeId)) return;

    visitedRefs.add(obj);
    visitedRefs.add(record);
    if (nodeId) visitedIds.add(nodeId);

    try {
      const resolvedCurrency = normalizeSchemaCurrency(record.priceCurrency, inheritedCurrency || currencyHint);
      const nodeMeta = extractNodeMeta(record, idIndex, visitedIds, inheritedMeta, isVariantProduct);

      const activeSalePrices: number[] = [];
      let hasOriginalSpec = false;

      // Check priceSpecification first so active SalePrice specs can supersede regular price
      if (record.priceSpecification) {
        const specs = Array.isArray(record.priceSpecification)
          ? record.priceSpecification
          : [record.priceSpecification];
        for (const spec of specs) {
          const specRecord = resolveJsonLdNode(spec, idIndex, visitedIds);
          if (!specRecord) continue;

          const priceTypeToken = typeof specRecord.priceType === 'string'
            ? normalizeSchemaTypeToken(specRecord.priceType)
            : '';

          if (priceTypeToken === 'saleprice' && isPriceSpecInactive(specRecord)) continue;
          if (isNonUnitPriceSpecification(specRecord, priceTypeToken)) continue;

          const specCustomHit = jsonLdPriceKey !== 'price'
            ? resolveJsonLdPathWithParent(specRecord, jsonLdPriceKey)
            : { value: undefined, parent: null };
          const hasSpecCustomScalar = isScalarPriceValue(specCustomHit.value);
          const specVal = hasSpecCustomScalar
            ? specCustomHit.value
            : (specRecord.price ?? specRecord.minPrice);

          if (isScalarPriceValue(specVal)) {
            const specCurrency = normalizeSchemaCurrency(specRecord.priceCurrency, resolvedCurrency);
            // `validForMemberTier` is not the only way a page says "members
            // only". Some publish `priceType: "Member Price"` or
            // `TierBenefitLoyaltyPrice` with no tier at all, and those were
            // emitted as plain `json-ld` -- a members-only price entering the
            // standard-price pool (issue #377). Classified through the same
            // helper the microdata extractor uses, so the two agree.
            const priceClass = classifySchemaPriceType({
              priceType: typeof specRecord.priceType === 'string' ? specRecord.priceType : null,
              hasMemberTier: Boolean(specRecord.validForMemberTier),
            });
            const isMember = priceClass === 'member-price';
            const isOriginal = priceClass === 'original-price';
            const method: ExtractionMethod = isMember
              ? 'member-price'
              : isOriginal
                ? 'original-price'
                : 'json-ld';

            const p = parsePrice(String(specVal), specCurrency, localeHint);
            if (p && p.price > 0) {
              if (priceTypeToken === 'saleprice' && method === 'json-ld') {
                activeSalePrices.push(p.price);
              }
              if (method === 'original-price') {
                hasOriginalSpec = true;
              }
              const specMeta = extractNodeMeta(specRecord, idIndex, visitedIds, nodeMeta);
              const priceTypeDisplay = formatSchemaToken(specRecord.priceType)
                ?? (specRecord.validForMemberTier ? 'MemberTier' : null);

              const target = method !== 'json-ld'
                ? secondaryCandidates
                : hasSpecCustomScalar
                  ? customCandidates
                  : defaultCandidates;
              target.push({
                price: p.price,
                currency: specCurrency,
                method,
                context: buildJsonLdContext(specMeta, method, priceTypeDisplay),
                confidence: 0.95
              });
            }
          }
        }
      }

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
          ? normalizeSchemaCurrency(customHit.parent?.priceCurrency ?? customHit.inheritedCurrency, resolvedCurrency)
          : resolvedCurrency;

        // The retailer's locale is passed through rather than left
        // undefined (issue #293). schema.org requires a dot decimal point
        // and no readability separators, but non-compliant markup is
        // common, and hardcoding `undefined` here meant a German site
        // emitting "1.299" was always read as 1.30 -- a 1000x error in the
        // direction that fires a price-drop alert.
        const p = parsePrice(String(val), candidateCurrency, localeHint);
        if (p && p.price > 0) {
          if (hasCustomScalar) {
            customCandidates.push({
              price: p.price,
              currency: candidateCurrency,
              method: 'json-ld',
              context: buildJsonLdContext(nodeMeta, 'json-ld'),
              confidence: 0.95
            });
          } else if (activeSalePrices.length > 0) {
            if (!hasOriginalSpec && p.price > Math.min(...activeSalePrices)) {
              secondaryCandidates.push({
                price: p.price,
                currency: candidateCurrency,
                method: 'original-price',
                context: buildJsonLdContext(nodeMeta, 'original-price'),
                confidence: 0.95
              });
            }
          } else {
            defaultCandidates.push({
              price: p.price,
              currency: candidateCurrency,
              method: 'json-ld',
              context: buildJsonLdContext(nodeMeta, 'json-ld'),
              confidence: 0.95
            });
          }
        }
      }

      // Recurse into child properties, skipping noise containers
      for (const key of Object.keys(record)) {
        if (key === 'priceSpecification' || IGNORED_SCHEMA_KEYS.has(key)) continue;
        if (key === 'offers') {
          const offers = Array.isArray(record.offers) ? record.offers : [record.offers];
          offers.forEach((offer) => {
            findData(offer, depth + 1, resolvedCurrency, visitedIds, visitedRefs, nodeMeta, false);
          });
        } else {
          findData(record[key], depth + 1, resolvedCurrency, visitedIds, visitedRefs, nodeMeta, key === 'hasVariant');
        }
      }
    } finally {
      visitedRefs.delete(obj);
      visitedRefs.delete(record);
      if (nodeId) visitedIds.delete(nodeId);
    }
  };

  for (const data of parsedDocs) {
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
