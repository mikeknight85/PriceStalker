import { CheerioAPI } from 'cheerio';
import { PriceCandidate, StockStatus } from '../../../types/scraper';
import { parsePrice } from '../../../utils/scraping/priceParser';
import {
  IGNORED_SCHEMA_KEYS,
  IGNORED_SCHEMA_TYPES,
  normalizeSchemaCurrency,
  normalizeSchemaTypeToken,
} from './jsonld-utils';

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
export function findEnclosingProductOrOfferScope($: CheerioAPI, el: CheerioElement) {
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
    const rawVal = (node.attr('content') || node.text() || '').trim();
    if (!rawVal) return;

    const rawCurrency = findScopedCurrency($, scope, el);
    const resolvedCurrency = normalizeSchemaCurrency(rawCurrency, currencyHint);

    const parsed = parsePrice(rawVal, resolvedCurrency, localeHint);
    if (parsed && parsed.price > 0) {
      candidates.push({
        price: parsed.price,
        currency: resolvedCurrency,
        method: 'schema-microdata',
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
