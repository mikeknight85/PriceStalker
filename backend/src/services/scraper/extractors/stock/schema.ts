import { CheerioAPI } from 'cheerio';
import { StockStatus } from '../../../../types/scraper';
import { StockCandidate } from './index';
import {
  IGNORED_SCHEMA_KEYS,
  JSONLD_MAX_DEPTH,
  hasSchemaType,
  isIgnoredSchemaNode,
  parseJsonLdScripts,
} from '../jsonld-utils';

interface ExtractedOffer {
  value: StockStatus;
  url?: string;
  sku?: string;
  seller?: string;
  hasVariantIndicator: boolean;
  context: string;
}

function parseAvailability(val: unknown): StockStatus | null {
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
    a.includes('instoreonly')
  ) {
    return 'in_stock';
  }
  return null;
}

function extractSeller(o: Record<string, unknown>): string | undefined {
  if (!o || !o.seller) return undefined;
  if (typeof o.seller === 'string') return o.seller.trim().toLowerCase() || undefined;
  if (typeof o.seller === 'object' && !Array.isArray(o.seller)) {
    const sellerObj = o.seller as Record<string, unknown>;
    if (sellerObj.name) return String(sellerObj.name).trim().toLowerCase() || undefined;
  }
  return undefined;
}

function normalizePathname(rawUrl: string, baseOrigin: string): string | null {
  try {
    const parsed = new URL(rawUrl, baseOrigin);
    const trimmed = parsed.pathname.replace(/\/+$/, '') || '/';
    return trimmed === '/' ? null : trimmed;
  } catch {
    return null;
  }
}

function matchesTargetUrl(
  offerUrl: string | undefined,
  offerSku: string | undefined,
  targetUrl: string,
  allowPathOnlyMatch: boolean
): boolean {
  try {
    const target = new URL(targetUrl, 'https://dummy.base');
    const targetVariant = target.searchParams.get('variant') || target.searchParams.get('sku') || target.searchParams.get('id');

    if (offerSku && targetVariant && offerSku.toLowerCase() === targetVariant.toLowerCase()) {
      return true;
    }

    if (offerUrl) {
      const offer = new URL(offerUrl, target.origin);
      const offerVariant = offer.searchParams.get('variant') || offer.searchParams.get('sku') || offer.searchParams.get('id');

      if (targetVariant && offerVariant) {
        return targetVariant.toLowerCase() === offerVariant.toLowerCase();
      }

      if (offer.pathname === target.pathname && offer.search && offer.search === target.search) {
        return true;
      }

      if (allowPathOnlyMatch && !targetVariant && !offerVariant) {
        const normOfferPath = offer.pathname.replace(/\/+$/, '') || '/';
        const normTargetPath = target.pathname.replace(/\/+$/, '') || '/';
        if (normOfferPath !== '/' && normOfferPath === normTargetPath && offer.search === target.search) {
          return true;
        }
      }
    }
  } catch {
    if (offerSku && targetUrl.toLowerCase().includes(offerSku.toLowerCase())) {
      return true;
    }
    if (offerUrl && (targetUrl.includes(offerUrl) || offerUrl.includes(targetUrl))) {
      return true;
    }
  }
  return false;
}

function pushOfferCandidate(offerObj: Record<string, unknown>, jsonLdOffers: ExtractedOffer[]): void {
  if (!offerObj.availability) return;
  const status = parseAvailability(offerObj.availability);
  if (!status) return;

  const seller = extractSeller(offerObj);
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
    offerObj.sku ||
    (typeof offerObj.url === 'string' && (offerObj.url.includes('variant=') || offerObj.url.includes('sku=')))
  );
  jsonLdOffers.push({
    value: status,
    url: typeof offerObj.url === 'string' ? offerObj.url : undefined,
    sku: typeof offerObj.sku === 'string' || typeof offerObj.sku === 'number' ? String(offerObj.sku) : undefined,
    seller,
    hasVariantIndicator,
    context: String(offerObj.availability)
  });
}

/**
 * Checks for stock status using schema.org availability metadata and JSON-LD offers.
 */
export function checkSchemaStock($: CheerioAPI, targetUrl?: string): StockCandidate[] {
  const candidates: StockCandidate[] = [];

  // itemprop availability Check
  const availEl = $('[itemprop="availability"]').first();
  const availability = (availEl.attr('content') || availEl.attr('href') || availEl.text() || '').trim();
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

  /**
   * Depth-limited so a deeply nested graph loses only what is below the
   * limit, rather than everything (issue #166).
   */
  const walk = (obj: unknown, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > JSONLD_MAX_DEPTH) return;

    if (Array.isArray(obj)) {
      obj.forEach(n => walk(n, depth + 1));
      return;
    }

    if (isIgnoredSchemaNode(obj)) return;

    const record = obj as Record<string, unknown>;

    if (record.offers) {
      const offersList = Array.isArray(record.offers) ? record.offers : [record.offers];
      for (const o of offersList) {
        if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
        const offerRec = o as Record<string, unknown>;
        pushOfferCandidate(offerRec, jsonLdOffers);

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
          walk(offerRec, depth + 1);
        }
      }
    } else if (hasSchemaType(record, 'Offer')) {
      pushOfferCandidate(record, jsonLdOffers);
    }

    if (record['@graph']) {
      if (Array.isArray(record['@graph'])) {
        record['@graph'].forEach(n => walk(n, depth + 1));
      } else {
        walk(record['@graph'], depth + 1);
      }
    } else {
      for (const [key, val] of Object.entries(record)) {
        // Skip descending into offers if we already processed them on the parent object,
        // and skip non-product noise containers.
        if (key !== 'offers' && !IGNORED_SCHEMA_KEYS.has(key)) {
          walk(val, depth + 1);
        }
      }
    }
  };

  for (const data of parseJsonLdScripts($)) {
    walk(data);
  }

  // Resolve multiple conflicting JSON-LD candidates (issue #169).
  if (jsonLdOffers.length > 0) {
    let resolvedOffer: ExtractedOffer = jsonLdOffers[0];

    if (jsonLdOffers.length > 1) {
      // 1. If targetUrl is provided, prefer the offer/variant explicitly matching the tracked listing
      let matchedByUrl: ExtractedOffer | undefined;
      if (targetUrl) {
        let baseOrigin = 'https://dummy.base';
        try {
          baseOrigin = new URL(targetUrl, baseOrigin).origin;
        } catch {
          // Keep dummy origin
        }
        const distinctOfferPaths = new Set(
          jsonLdOffers
            .map(o => (o.url ? normalizePathname(o.url, baseOrigin) : null))
            .filter((p): p is string => Boolean(p))
        );
        const allowPathOnlyMatch = distinctOfferPaths.size > 1;
        matchedByUrl = jsonLdOffers.find(o => matchesTargetUrl(o.url, o.sku, targetUrl, allowPathOnlyMatch));
      }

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
  }

  return candidates;
}
