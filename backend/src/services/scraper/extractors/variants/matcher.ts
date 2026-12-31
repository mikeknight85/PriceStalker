import type { StockStatus } from '../../../../types/scraper';
import {
  ExtractedVariant,
  VariantExtractionMode,
  VariantResolutionResult,
  VariantTarget,
  normalizeVariantOptions,
  normalizeVariantToken,
  splitOptionTokens,
} from '../../../../types/variants';

function getVariantTokenSet(variant: ExtractedVariant): Set<string> {
  const tokens = new Set<string>();
  const rawEntries = [
    ...(variant.options || []),
    ...splitOptionTokens(variant.label || ''),
  ];

  for (const entry of rawEntries) {
    for (const part of splitOptionTokens(entry)) {
      const norm = normalizeVariantToken(part);
      if (norm) tokens.add(norm);
    }
  }
  return tokens;
}

function sameTokens(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every(token => b.has(token));
}

/**
 * Finds the variants a stored choice refers to.
 *
 * An ID is the strongest identity a page offers: it survives renaming and
 * reordering. When it is gone, only a variant with exactly the same options may
 * take its place, because a looser match would be a different variant. Options
 * typed by hand, without an ID, may name part of a variant ("Small" for any
 * colour of small), but an exact match still wins over a partial one.
 *
 * Matches whole tokens only (`Small` does not match `X Small`).
 */
export function matchVariants(variants: ExtractedVariant[], target: VariantTarget): ExtractedVariant[] {
  const targetTokens = new Set(
    (normalizeVariantOptions(target.variantOptions) || []).map(normalizeVariantToken).filter(Boolean)
  );
  const byExactOptions = (pool: ExtractedVariant[]) =>
    targetTokens.size > 0 ? pool.filter(v => sameTokens(getVariantTokenSet(v), targetTokens)) : [];

  const targetId = target.variantId?.trim().toLowerCase();
  if (targetId) {
    const byId = variants.filter(v => v.id?.trim().toLowerCase() === targetId);
    // Some shops repeat one ID on several variants; the options then decide.
    if (byId.length > 1 && targetTokens.size > 0) return byExactOptions(byId);
    return byId.length > 0 ? byId : byExactOptions(variants);
  }

  const exact = byExactOptions(variants);
  if (exact.length > 0 || targetTokens.size === 0) return exact;
  return variants.filter(variant => {
    const tokens = getVariantTokenSet(variant);
    return [...targetTokens].every(token => tokens.has(token));
  });
}

/** Best first: what a shopper could buy, then what we cannot tell, then what is sold out. */
const STOCK_PRECEDENCE: readonly StockStatus[] = [
  'in_stock', 'pre_order', 'member_only', 'unknown', 'out_of_stock', 'not_available',
];

/**
 * Resolves the stock status and price of the chosen variant.
 *
 * - No variants on the page -> `no_variants_found`
 * - Variants, but not the chosen one -> `no_match`
 * - Several matches -> the best status any of them has, at its lowest price
 *
 * The price is null when every match is sold out: what a sold-out variant lists
 * is not a price anyone can pay. Its listed price stays in `matchedVariants`.
 */
export function resolveVariantScrape(
  variants: ExtractedVariant[],
  target: VariantTarget,
  strategy: VariantExtractionMode,
  currencyHint?: string | null
): VariantResolutionResult {
  return summariseMatches(variants, matchVariants(variants, target), strategy, currencyHint);
}

/** As above, for matches found some other way. */
export function summariseMatches(
  variants: ExtractedVariant[],
  matched: ExtractedVariant[],
  strategy: VariantExtractionMode,
  currencyHint?: string | null
): VariantResolutionResult {
  const base = { strategy, totalVariants: variants.length, matchedVariants: matched, hasVariantPrice: false };
  if (variants.length === 0) return { ...base, status: 'no_variants_found' };
  if (matched.length === 0) return { ...base, status: 'no_match' };

  const stockStatus = STOCK_PRECEDENCE.find(status => matched.some(v => v.stockStatus === status)) ?? 'unknown';
  const hasPrice = (v: ExtractedVariant): v is ExtractedVariant & { price: number } =>
    typeof v.price === 'number' && Number.isFinite(v.price) && v.price > 0;
  const cheapest = stockStatus === 'out_of_stock' || stockStatus === 'not_available'
    ? undefined
    : matched.filter(v => v.stockStatus === stockStatus).filter(hasPrice).sort((a, b) => a.price - b.price)[0];

  return {
    ...base,
    status: 'matched',
    stockStatus,
    ...(stockStatus === 'unknown'
      ? { stockUnknownReason: matched.some(v => v.availabilityText) ? 'stock_unrecognised' : 'stock_not_found' }
      : {}),
    usesPageStock: stockStatus === 'unknown' && matched.every(v => v.usesPageStock === true),
    price: cheapest ? { price: cheapest.price, currency: cheapest.currency || currencyHint || '' } : null,
    hasVariantPrice: matched.some(hasPrice),
  };
}
