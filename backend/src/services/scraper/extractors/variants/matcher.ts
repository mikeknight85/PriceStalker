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

/**
 * Matches extracted variants against either a bound variant ID or typed option tokens.
 * Enforces whole-token matching only (`Small` will not match `X Small`) with
 * case, space, and hyphen normalization (`x-large` and `XLarge` both match `X Large`).
 */
export function matchVariants(variants: ExtractedVariant[], target: VariantTarget): ExtractedVariant[] {
  const targetId = typeof target.variantId === 'string' ? target.variantId.trim() : '';
  if (targetId) {
    const targetLower = targetId.toLowerCase();
    return variants.filter(v => v.id && v.id.trim().toLowerCase() === targetLower);
  }

  const normalizedTargetOptions = normalizeVariantOptions(target.variantOptions);
  if (!normalizedTargetOptions || normalizedTargetOptions.length === 0) {
    return [];
  }

  const targetTokens = normalizedTargetOptions
    .map(normalizeVariantToken)
    .filter(Boolean);

  if (targetTokens.length === 0) return [];

  return variants.filter(variant => {
    const tokenSet = getVariantTokenSet(variant);
    return targetTokens.every(t => tokenSet.has(t));
  });
}

/**
 * Resolves final stock status and price for a tracked URL's target variant:
 * - No variants found on page -> `no_variants_found` (treat scrape as failed)
 * - Variants present, none match -> `no_match` (mark URL out of stock)
 * - Multiple matches -> `in_stock` if any match is in stock, using lowest in-stock price
 */
export function resolveVariantScrape(
  variants: ExtractedVariant[],
  target: VariantTarget,
  strategy: VariantExtractionMode,
  currencyHint?: string | null
): VariantResolutionResult {
  if (variants.length === 0) {
    return {
      status: 'no_variants_found',
      strategy,
      totalVariants: 0,
      matchedVariants: [],
      hasVariantPrice: false,
    };
  }

  const matched = matchVariants(variants, target);
  if (matched.length === 0) {
    return {
      status: 'no_match',
      strategy,
      totalVariants: variants.length,
      matchedVariants: [],
      stockStatus: 'out_of_stock',
      price: null,
      hasVariantPrice: false,
    };
  }

  const inStockMatches = matched.filter(v => v.stockStatus === 'in_stock');
  const preOrderMatches = matched.filter(v => v.stockStatus === 'pre_order');
  const memberOnlyMatches = matched.filter(v => v.stockStatus === 'member_only');

  let stockStatus: StockStatus = 'out_of_stock';
  let activePool: ExtractedVariant[] = [];

  if (inStockMatches.length > 0) {
    stockStatus = 'in_stock';
    activePool = inStockMatches;
  } else if (preOrderMatches.length > 0) {
    stockStatus = 'pre_order';
    activePool = preOrderMatches;
  } else if (memberOnlyMatches.length > 0) {
    stockStatus = 'member_only';
    activePool = memberOnlyMatches;
  }

  const hasVariantPrice = matched.some(v => typeof v.price === 'number' && Number.isFinite(v.price) && v.price > 0);

  let selectedPrice: { price: number; currency: string } | null = null;
  if (activePool.length > 0) {
    const priced = activePool
      .filter((v): v is ExtractedVariant & { price: number } => typeof v.price === 'number' && Number.isFinite(v.price) && v.price > 0)
      .sort((a, b) => a.price - b.price);
    if (priced.length > 0) {
      selectedPrice = {
        price: priced[0].price,
        currency: priced[0].currency || currencyHint || '',
      };
    }
  }

  return {
    status: 'matched',
    strategy,
    totalVariants: variants.length,
    matchedVariants: matched,
    stockStatus,
    price: selectedPrice,
    hasVariantPrice,
  };
}
