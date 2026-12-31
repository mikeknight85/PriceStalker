import { CheerioAPI } from 'cheerio';
import { StockStatus } from '../../../../types/scraper';
import { StockCandidate } from './index';
import {
  IGNORED_SCHEMA_KEYS,
  JSONLD_MAX_DEPTH,
  buildJsonLdIdIndex,
  hasSchemaType,
  isIgnoredSchemaNode,
  parseJsonLdScripts,
  resolveJsonLdNode,
} from '../jsonld-utils';
import { selectMatchingVariantItem } from '../schema-variant';
import { extractMicrodataAvailability } from '../microdata-utils';

interface ExtractedOffer {
  value: StockStatus;
  url?: string;
  sku?: string;
  seller?: string;
  hasVariantIndicator: boolean;
  context: string;
}

/** Maps a schema.org availability value to a status, or null if unrecognised. */
export function parseAvailability(val: unknown): StockStatus | null {
  if (!val) return null;
  const a = String(val).trim().toLowerCase();
  if (
    a.includes('outofstock') ||
    a.includes('out of stock') ||
    a.includes('discontinued') ||
    a.includes('soldout') ||
    a.includes('sold out') ||
    a.includes('backorder') ||
    a.includes('back-order') ||
    a === 'reserved' ||
    a.endsWith('/reserved')
  ) {
    return 'out_of_stock';
  } else if (
    a.includes('preorder') ||
    a.includes('pre-order') ||
    a.includes('pre order') ||
    a.includes('presale') ||
    a.includes('pre-sale') ||
    a.includes('pre sale')
  ) {
    return 'pre_order';
  } else if (
    a.endsWith('/instock') ||
    a.includes('limitedavailability') ||
    a.includes('instock') ||
    a === 'in stock' ||
    a === 'available' ||
    a.includes('onlineonly') ||
    a.endsWith('/instoreonly') ||
    a.includes('instoreonly') ||
    a.includes('madetoorder') ||
    a.includes('made to order') ||
    a.includes('made-to-order')
  ) {
    return 'in_stock';
  }
  return null;
}

function extractSeller(
  o: Record<string, unknown>,
  idIndex?: ReadonlyMap<string, Record<string, unknown>>
): string | undefined {
  if (!o || !o.seller) return undefined;
  if (typeof o.seller === 'string') return o.seller.trim().toLowerCase() || undefined;
  const sellerObj = resolveJsonLdNode(o.seller, idIndex);
  if (sellerObj && sellerObj.name) {
    return String(sellerObj.name).trim().toLowerCase() || undefined;
  }
  return undefined;
}

function pushOfferCandidate(
  offerObj: Record<string, unknown>,
  jsonLdOffers: ExtractedOffer[],
  idIndex: ReadonlyMap<string, Record<string, unknown>>,
  seenOfferObjects: WeakSet<object>,
  unrecognised: string[]
): void {
  const resolvedOffer = resolveJsonLdNode(offerObj, idIndex);
  if (!resolvedOffer) return;
  if (seenOfferObjects.has(resolvedOffer)) return;
  if (!resolvedOffer.availability) return;

  const status = parseAvailability(resolvedOffer.availability);
  if (!status) {
    unrecognised.push(String(resolvedOffer.availability));
    return;
  }

  seenOfferObjects.add(resolvedOffer);
  const seller = extractSeller(resolvedOffer, idIndex);
  /*
   * `itemCondition` is deliberately not a variant indicator. It appears on
   * practically every marketplace offer -- NewCondition, UsedCondition,
   * RefurbishedCondition -- and describes the goods, not a purchasable
   * variant axis. Treating it as one sent any page that marks condition but
   * omits seller names down the variant branch, and that branch is
   * optimistic: a sold-out retail listing beside an in-stock used-condition
   * seller resolved to in_stock, which is issue #169's original bug intact.
   * `distinctSellers.size > 1` would have caught it, but only when both
   * offers name a seller, and seller is the field sites most often omit.
   *
   * `sku` and the `variant=`/`sku=` URL markers are the real signals.
   */
  const hasVariantIndicator = Boolean(
    resolvedOffer.sku ||
    (typeof resolvedOffer.url === 'string' && (resolvedOffer.url.includes('variant=') || resolvedOffer.url.includes('sku=')))
  );
  jsonLdOffers.push({
    value: status,
    url: typeof resolvedOffer.url === 'string' ? resolvedOffer.url : undefined,
    sku: typeof resolvedOffer.sku === 'string' || typeof resolvedOffer.sku === 'number' ? String(resolvedOffer.sku) : undefined,
    seller,
    hasVariantIndicator,
    context: String(resolvedOffer.availability)
  });
}

/**
 * Checks for stock status using schema.org availability metadata and JSON-LD offers.
 */
export function checkSchemaStock($: CheerioAPI, targetUrl?: string): StockCandidate[] {
  const candidates: StockCandidate[] = [];

  // itemprop availability Check (scoped away from related/review containers)
  const availability = extractMicrodataAvailability($, parseAvailability);
  if (availability) {
    const schemaStatus = parseAvailability(availability);
    if (schemaStatus) {
      candidates.push({
        value: schemaStatus,
        method: 'schema.org',
        selector: '[itemprop="availability"]',
        context: availability,
        confidence: 0.90
      });
    } else {
      candidates.push({
        value: 'unknown',
        method: 'schema.org',
        selector: '[itemprop="availability"]',
        context: availability,
        confidence: 0.10
      });
    }
  }

  // JSON-LD Availability Check
  const jsonLdOffers: ExtractedOffer[] = [];
  const unrecognisedOffers: string[] = [];
  const parsedDocs = parseJsonLdScripts($);
  const idIndex = buildJsonLdIdIndex(parsedDocs);
  const seenOfferObjects = new WeakSet<object>();

  /**
   * Depth-limited so a deeply nested graph loses only what is below the
   * limit, rather than everything (issue #166).
   */
  const walk = (
    obj: unknown,
    depth = 0,
    visitedIds: Set<string> = new Set(),
    visitedRefs: Set<object> = new Set()
  ) => {
    if (!obj || typeof obj !== 'object' || depth > JSONLD_MAX_DEPTH) return;

    if (Array.isArray(obj)) {
      obj.forEach(n => walk(n, depth + 1, visitedIds, visitedRefs));
      return;
    }

    if (visitedRefs.has(obj)) return;

    const record = resolveJsonLdNode(obj, idIndex, visitedIds);
    if (!record || visitedRefs.has(record) || isIgnoredSchemaNode(record)) return;

    const nodeId = typeof record['@id'] === 'string' ? record['@id'].trim() : '';
    if (nodeId && visitedIds.has(nodeId)) return;

    visitedRefs.add(obj);
    visitedRefs.add(record);
    if (nodeId) visitedIds.add(nodeId);

    try {
      if (record.offers) {
        const offersList = Array.isArray(record.offers) ? record.offers : [record.offers];
        for (const o of offersList) {
          const offerRec = resolveJsonLdNode(o, idIndex, visitedIds);
          if (!offerRec) continue;
          pushOfferCandidate(offerRec, jsonLdOffers, idIndex, seenOfferObjects, unrecognisedOffers);

          /*
           * An AggregateOffer holds the real Offer entries in its own
           * `offers` array and usually carries no `availability` itself, so
           * the loop above finds nothing in it. The `key !== 'offers'` skip
           * further down then stops the walker ever reaching them, which
           * lost every candidate for the commonest multi-offer shape there
           * is -- `Product > AggregateOffer > offers[]`, what any site
           * showing a price range or a seller list emits.
           *
           * Descending here rather than relaxing that skip keeps its intent:
           * offers already processed on the parent are still not re-walked.
           */
          if (offerRec.offers) {
            walk(offerRec, depth + 1, visitedIds, visitedRefs);
          } else if (
            hasSchemaType(offerRec, 'AggregateOffer') &&
            !offerRec.availability &&
            offerRec.offerCount !== undefined &&
            offerRec.offerCount !== null &&
            String(offerRec.offerCount).trim() !== '' &&
            Number(offerRec.offerCount) === 0 &&
            !seenOfferObjects.has(offerRec)
          ) {
            seenOfferObjects.add(offerRec);
            jsonLdOffers.push({
              value: 'out_of_stock',
              url: typeof offerRec.url === 'string' ? offerRec.url : undefined,
              seller: extractSeller(offerRec, idIndex),
              hasVariantIndicator: false,
              context: 'AggregateOffer.offerCount=0',
            });
          }
        }
      } else if (hasSchemaType(record, 'Offer')) {
        pushOfferCandidate(record, jsonLdOffers, idIndex, seenOfferObjects, unrecognisedOffers);
      } else if (
        hasSchemaType(record, 'AggregateOffer') &&
        !record.availability &&
        record.offerCount !== undefined &&
        record.offerCount !== null &&
        String(record.offerCount).trim() !== '' &&
        Number(record.offerCount) === 0 &&
        !seenOfferObjects.has(record)
      ) {
        seenOfferObjects.add(record);
        jsonLdOffers.push({
          value: 'out_of_stock',
          url: typeof record.url === 'string' ? record.url : undefined,
          seller: extractSeller(record, idIndex),
          hasVariantIndicator: false,
          context: 'AggregateOffer.offerCount=0',
        });
      }

      if (record['@graph']) {
        if (Array.isArray(record['@graph'])) {
          record['@graph'].forEach(n => walk(n, depth + 1, visitedIds, visitedRefs));
        } else {
          walk(record['@graph'], depth + 1, visitedIds, visitedRefs);
        }
      } else {
        for (const [key, val] of Object.entries(record)) {
          // Skip descending into offers if we already processed them on the parent object,
          // and skip non-product noise containers.
          if (key !== 'offers' && !IGNORED_SCHEMA_KEYS.has(key)) {
            walk(val, depth + 1, visitedIds, visitedRefs);
          }
        }
      }
    } finally {
      visitedRefs.delete(obj);
      visitedRefs.delete(record);
      if (nodeId) visitedIds.delete(nodeId);
    }
  };

  for (const data of parsedDocs) {
    walk(data);
  }

  // Resolve multiple conflicting JSON-LD candidates (issue #169).
  if (jsonLdOffers.length > 0) {
    let resolvedOffer: ExtractedOffer = jsonLdOffers[0];

    if (jsonLdOffers.length > 1) {
      // 1. If targetUrl is provided, prefer the offer/variant explicitly matching the tracked listing
      const matchedByUrl = selectMatchingVariantItem(jsonLdOffers, targetUrl);

      if (matchedByUrl) {
        resolvedOffer = matchedByUrl;
      } else {
        // 2. Check for multiple distinct sellers (marketplace listings)
        const sellerNames = jsonLdOffers.map(o => o.seller).filter((s): s is string => Boolean(s));
        const distinctSellers = new Set(sellerNames);

        if (distinctSellers.size > 1) {
          // Multiple marketplace sellers: primary buybox offer (first offer) takes precedence
          resolvedOffer = jsonLdOffers[0];
        } else {
          // 3. Same seller or no seller info: check if offers are product variants
          const anyHasVariant = jsonLdOffers.some(o => o.hasVariantIndicator);
          if (anyHasVariant) {
            // Variant listing from the same retailer (e.g. Shopify sizes S, M, L):
            // On a base product URL, any available variant means the product can be purchased.
            const inStockVariant = jsonLdOffers.find(o => o.value === 'in_stock');
            const preOrderVariant = jsonLdOffers.find(o => o.value === 'pre_order');
            resolvedOffer = inStockVariant || preOrderVariant || jsonLdOffers[0];
          } else {
            // Non-variant multi-offer: default to primary/buybox offer
            resolvedOffer = jsonLdOffers[0];
          }
        }
      }
    }

    candidates.push({
      value: resolvedOffer.value,
      method: 'json-ld',
      selector: 'json-ld.offers.availability',
      context: resolvedOffer.context,
      confidence: 0.99
    });
  } else if (unrecognisedOffers.length > 0) {
    // Same as the microdata branch above: `unknown` never wins, it only records
    // that the page did state something (issue #391).
    candidates.push({
      value: 'unknown',
      method: 'json-ld',
      selector: 'json-ld.offers.availability',
      context: unrecognisedOffers[0],
      confidence: 0.10
    });
  }

  return candidates;
}
