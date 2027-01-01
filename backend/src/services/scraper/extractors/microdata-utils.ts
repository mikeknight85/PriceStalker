import { CheerioAPI } from 'cheerio';
import { PriceCandidate, StockStatus } from '../../../types/scraper';
import { parsePrice } from '../../../utils/scraping/priceParser';
import {
  IGNORED_SCHEMA_KEYS,
  IGNORED_SCHEMA_TYPES,
  normalizeSchemaCurrency,
  normalizeSchemaTypeToken,
} from './jsonld-utils';

import { readPriceText } from './price-text';
import { classifySchemaPriceType, formatSchemaToken, type SchemaPriceClass } from './schema-price-type';

const IGNORED_MICRODATA_PROPS: ReadonlySet<string> = new Set(
  Array.from(IGNORED_SCHEMA_KEYS, k => k.toLowerCase())
);

const PRODUCT_OR_OFFER_TYPES: ReadonlySet<string> = new Set([
  'product',
  'productgroup',
  'offer',
  'aggregateoffer',
]);

type CheerioElement = Parameters<CheerioAPI>[0];
/** What `.parents()` returns: a selection of elements, named through cheerio's own types. */
type ElementSelection = ReturnType<ReturnType<CheerioAPI>['parents']>;

function parseTypeTokens(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .trim()
    .split(/\s+/)
    .map(normalizeSchemaTypeToken)
    .filter(Boolean);
}

/**
 * Returns true when an element or any ancestor belongs to a non-product Microdata container
 * (e.g. `isRelatedTo`, `isSimilarTo`, `Review`, `ItemList`, `BreadcrumbList`).
 */
export function isInsideIgnoredMicrodataContainer($: CheerioAPI, el: CheerioElement): boolean {
  const nodes = [$(el), ...$(el).parents().toArray().map(parent => $(parent))];

  for (const node of nodes) {
    const propAttr = node.attr('itemprop');
    if (propAttr) {
      const propTokens = propAttr.trim().toLowerCase().split(/\s+/);
      if (propTokens.some(t => IGNORED_MICRODATA_PROPS.has(t))) {
        return true;
      }
    }

    const typeTokens = parseTypeTokens(node.attr('itemtype'));
    if (typeTokens.length > 0 && typeTokens.every(t => IGNORED_SCHEMA_TYPES.has(t))) {
      return true;
    }
  }

  return false;
}

/**
 * Finds the nearest enclosing `[itemscope][itemtype]` matching Product, ProductGroup, Offer, or AggregateOffer.
 */
export function findEnclosingProductOrOfferScope(
  $: CheerioAPI,
  el: CheerioElement
): ElementSelection | null {
  const parents = $(el).parents('[itemscope][itemtype]').toArray();
  for (const parent of parents) {
    const tokens = parseTypeTokens($(parent).attr('itemtype'));
    if (tokens.some(t => PRODUCT_OR_OFFER_TYPES.has(t))) {
      return $(parent);
    }
  }
  return null;
}

/**
 * Extracts `[itemprop="availability"]` values while ignoring related-product/review containers
 * and preferring elements scoped to a Product or Offer `itemscope`.
 */
export function extractMicrodataAvailability(
  $: CheerioAPI,
  parseAvailability: (val: unknown) => StockStatus | null
): string | null {
  const candidates: Array<{ raw: string; inProductScope: boolean; parsed: StockStatus | null }> = [];

  $('[itemprop="availability"]').each((_, el) => {
    if (isInsideIgnoredMicrodataContainer($, el)) return;

    const node = $(el);
    const raw = (node.attr('content') || node.attr('href') || node.text() || '').trim();
    if (!raw) return;

    candidates.push({
      raw,
      inProductScope: Boolean(findEnclosingProductOrOfferScope($, el)),
      parsed: parseAvailability(raw),
    });
  });

  if (candidates.length === 0) return null;

  const best =
    candidates.find(c => c.inProductScope && c.parsed !== null) ||
    candidates.find(c => c.parsed !== null) ||
    candidates.find(c => c.inProductScope) ||
    candidates[0];

  return best.raw;
}

function findScopedCurrency(
  $: CheerioAPI,
  scope: ReturnType<CheerioAPI>,
  el: CheerioElement
): string {
  const scopeNode = scope.get(0);
  const searchScopes = [scope];

  const parentScope = findEnclosingProductOrOfferScope($, el);
  if (parentScope) {
    const ancestorProductScope = scope.parents('[itemscope][itemtype]').toArray().find(parent => {
      const tokens = parseTypeTokens($(parent).attr('itemtype'));
      return tokens.some(t => PRODUCT_OR_OFFER_TYPES.has(t));
    });
    if (ancestorProductScope) {
      searchScopes.push($(ancestorProductScope));
    }
  }

  for (const currentScope of searchScopes) {
    const currentScopeNode = currentScope.get(0);
    let found = '';
    currentScope.find('[itemprop="priceCurrency"]').each((_, currEl) => {
      if (found) return;
      if (isInsideIgnoredMicrodataContainer($, currEl)) return;

      const nearestScope = $(currEl).parents('[itemscope]').first().get(0);
      if (nearestScope && nearestScope !== currentScopeNode && nearestScope !== scopeNode) {
        return;
      }

      const raw = ($(currEl).attr('content') || $(currEl).text() || '').trim();
      if (raw) {
        found = raw;
      }
    });
    if (found) return found;
  }

  return '';
}

/**
 * Extracts price candidates from scoped Schema.org Microdata (`Product`/`Offer` `itemscope`),
 * pairing each price with its scoped `[itemprop="priceCurrency"]`.
 */
/**
 * Classifies the price specification a microdata price sits inside, if any.
 *
 * `[itemprop="price"]` inside a `UnitPriceSpecification` is not necessarily the
 * price of the product: the same `Offer` can carry several specifications, and
 * schema.org says which is which through `priceType` and `validForMemberTier`
 * on the specification -- siblings of the `price` itself, not ancestors of it.
 * So the sibling properties have to be read from the specification scope, which
 * is what this walks up to find (issue #377).
 *
 * Harris Scarfe is the reported example:
 *
 *   <div itemprop="priceSpecification" itemscope
 *        itemtype="http://schema.org/UnitPriceSpecification">
 *     <meta itemprop="price" content="89.99"/>
 *     <meta itemprop="priceType" content="Member Price"/>
 *     <meta itemprop="validForMemberTier" content=".../welcome#Friends"/>
 *   </div>
 *
 * Returns `priceClass: null` both for a plain price and for a price outside any
 * specification; the caller treats those the same way.
 */
function inspectEnclosingPriceSpecification(
  $: CheerioAPI,
  el: CheerioElement
): { priceClass: SchemaPriceClass; priceTypeLabel: string | null } {
  const scope = $(el)
    .parents('[itemprop]')
    .filter((_, parent) => {
      const prop = $(parent).attr('itemprop');
      if (!prop) return false;
      return prop.trim().toLowerCase().split(/\s+/).includes('pricespecification');
    })
    .first();

  if (scope.length === 0) return { priceClass: null, priceTypeLabel: null };

  // Read only this specification's own properties. A nested specification
  // would otherwise borrow its parent's `priceType`.
  const ownProp = (name: string): string | undefined => {
    const match = scope
      .find(`[itemprop="${name}"]`)
      .filter((_, node) => {
        const nearest = $(node).parents('[itemprop="priceSpecification"]').first();
        return nearest.length > 0 && nearest.is(scope);
      })
      .first();
    if (match.length === 0) return undefined;
    return (match.attr('content') || match.attr('href') || match.text() || '').trim() || undefined;
  };

  const rawPriceType = ownProp('priceType');
  const hasMemberTier = ownProp('validForMemberTier') !== undefined;
  const priceClass = classifySchemaPriceType({
    priceType: rawPriceType,
    hasMemberTier,
  });
  const priceTypeLabel = formatSchemaToken(rawPriceType) ?? (hasMemberTier ? 'MemberTier' : null);

  return { priceClass, priceTypeLabel };
}

function ownScopeProp(
  $: CheerioAPI,
  scope: ReturnType<CheerioAPI>,
  name: string
): string | undefined {
  const match = scope
    .find(`[itemprop="${name}"]`)
    .filter((_, node) => {
      const nearest = $(node).parents('[itemscope]').first();
      return nearest.length > 0 && nearest.is(scope);
    })
    .first();
  if (match.length === 0) return undefined;
  return (match.attr('content') || match.attr('href') || match.text() || '').trim() || undefined;
}

function buildMicrodataContext(
  $: CheerioAPI,
  scope: ReturnType<CheerioAPI>,
  specInfo: { priceClass: SchemaPriceClass; priceTypeLabel: string | null }
): string | undefined {
  const scopeType = formatSchemaToken(scope.attr('itemtype')) || 'Product';
  const parts: string[] = [];

  const offerName = (scopeType === 'Offer' || scopeType === 'AggregateOffer')
    ? ownScopeProp($, scope, 'name')
    : undefined;
  if (offerName) {
    parts.push(offerName.length > 50 ? `${offerName.slice(0, 47)}...` : offerName);
  } else {
    const sku = ownScopeProp($, scope, 'sku');
    if (sku) parts.push(`SKU: ${sku}`);
  }

  if (specInfo.priceTypeLabel) parts.push(specInfo.priceTypeLabel);

  const avail = formatSchemaToken(ownScopeProp($, scope, 'availability'));
  if (avail) parts.push(avail);

  const isReclassified = specInfo.priceClass !== null;
  if (parts.length === 0) {
    return isReclassified ? 'Microdata (schema.org)' : undefined;
  }
  const summary = parts.join(' · ');
  return isReclassified ? `${summary} (Microdata)` : summary;
}

export function extractMicrodataPriceCandidates(
  $: CheerioAPI,
  currencyHint?: string,
  localeHint?: string
): PriceCandidate[] {
  const candidates: PriceCandidate[] = [];

  $('[itemprop="price"], [itemprop="lowPrice"]').each((_, el) => {
    if (isInsideIgnoredMicrodataContainer($, el)) return;

    const scope = findEnclosingProductOrOfferScope($, el);
    if (!scope) return;

    const node = $(el);
    const rawVal = (node.attr('content') || readPriceText($, el)).trim();
    if (!rawVal) return;

    const rawCurrency = findScopedCurrency($, scope, el);
    const resolvedCurrency = normalizeSchemaCurrency(rawCurrency, currencyHint);

    const parsed = parsePrice(rawVal, resolvedCurrency, localeHint);
    if (parsed && parsed.price > 0) {
      // A member or struck-through price must not be emitted as
      // `schema-microdata`, which is a *standard* price candidate weighted 1.5
      // in consensus. It would then compete against the price the user would
      // actually pay, and on a page advertising "$179.99, $89.99 for members"
      // the tracked price became a question of which way the weights fell.
      const specInfo = inspectEnclosingPriceSpecification($, el);
      candidates.push({
        price: parsed.price,
        currency: resolvedCurrency,
        method: specInfo.priceClass ?? 'schema-microdata',
        context: buildMicrodataContext($, scope, specInfo),
        confidence: 0.90,
      });
    }
  });

  const seen = new Set<string>();
  return candidates.filter(c => {
    const key = `${c.price}|${c.currency}|${c.method}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
