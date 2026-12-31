import type { PriceCandidate, ScrapedProductWithVoting } from '../../../types/scraper';
import {
  hasVariantTarget,
  type ExtractedVariant,
  type VariantChoice,
  type VariantExtractionMode,
  type VariantTarget,
} from '../../../types/variants';
import { selectMatchingVariantItem } from '../extractors/schema-variant';
import { resolveVariantScrape, summariseMatches } from '../extractors/variants';
import {
  PAGE_OPTION_ID_PREFIX,
  extractOpenPageOptions,
  extractPageOptions,
  haveDistinctPrices,
  nameRangeOptions,
} from './multi-option';
import { pricesMatch } from './utils';

/**
 * Which variant of a page is being tracked. This file is the only place that
 * decides it, in one order:
 *
 * 1. the variant the user picked, and never another in its place;
 * 2. without a pick, the variant the tracked URL names (`schema-variant.ts`);
 * 3. with neither, and several options at different prices, nobody knows. Adding
 *    a product asks; a check of a tracked product keeps the last price and says
 *    that a choice is needed.
 */
export function chooseVariant(input: {
  variants: ExtractedVariant[];
  strategy: VariantExtractionMode;
  target?: VariantTarget | null;
  url: string;
  candidates: PriceCandidate[];
  currencyHint?: string | null;
}): VariantChoice {
  const { variants, strategy, target, url, candidates, currencyHint } = input;

  if (target && hasVariantTarget(target)) {
    const pool = target.variantId?.startsWith(PAGE_OPTION_ID_PREFIX) ? extractPageOptions(candidates) : variants;
    return { by: 'user', resolution: resolveVariantScrape(pool, target, strategy, currencyHint) };
  }

  const named = selectMatchingVariantItem(
    variants.map(variant => ({ url: variant.url, sku: variant.id, variant })),
    url
  );
  if (named) return { by: 'url', resolution: summariseMatches(variants, [named.variant], strategy, currencyHint) };

  if (haveDistinctPrices(variants)) return { by: 'open', options: nameRangeOptions(variants, candidates) };
  const pageOptions = extractOpenPageOptions(candidates);
  return haveDistinctPrices(pageOptions) ? { by: 'open', options: pageOptions } : { by: 'none' };
}

const isPriced = (v: ExtractedVariant): v is ExtractedVariant & { price: number } =>
  typeof v.price === 'number' && v.price > 0;

/** The options as price candidates, each carrying the identity to store when it is picked. */
export function toOptionCandidates(options: ExtractedVariant[], method: string): PriceCandidate[] {
  return options.filter(isPriced).map(option => ({
    price: option.price,
    currency: option.currency || '',
    method,
    context: option.label,
    confidence: 0.95,
    variant: {
      variant_id: option.id ?? null,
      variant_options: option.options.length > 0 ? option.options : null,
      variant_label: option.label,
      stock_status: option.usesPageStock && option.stockStatus === 'unknown' ? null : option.stockStatus,
    },
  }));
}

/** The method recorded for a price that came from a variant rather than from the page. */
export function variantPriceMethod(strategy: VariantExtractionMode | undefined): string {
  return strategy === 'schema' ? 'json-ld' : 'variant';
}

/**
 * Puts a chosen variant in the result, or says why that is not possible.
 *
 * Used for the user's pick, and for a variant the URL names when the retailer
 * has its own variant source. For schema.org the ordinary price and stock
 * extraction already narrows itself to the variant in the URL. Returns true when the page's own price is still needed, because the
 * source lists the variant without one.
 */
export function applyChosenVariant(
  choice: Extract<VariantChoice, { by: 'user' | 'url' }>,
  result: ScrapedProductWithVoting,
  extractionSteps: string[]
): boolean {
  const { resolution } = choice;
  const whose = choice.by === 'user' ? "User's variant" : "The URL's variant";
  const pageStock = result.stockStatus;
  const pageUnknownReason = result.stockUnknownReason;
  const pageCandidates = result.priceCandidates;
  result.price = null;
  result.memberPrice = null;
  result.originalPrice = null;
  result.needsReview = false;

  if (resolution.status !== 'matched') {
    // Nothing on this page is known to be the tracked variant. Not a price, and
    // not a stock status either: "sold out" and "renamed" look the same here.
    const missing = resolution.status === 'no_match';
    result.stockStatus = 'unknown';
    result.stockUnknownReason = undefined;
    result.priceCandidates = [];
    result.needsReview = missing;
    if (missing) result.reviewReason = 'multiple_options';
    result.failureReason = missing ? 'variant_not_found' : 'no_variants_found';
    result.unavailableReason = missing ? 'variant_not_found' : 'variant_extraction_failed';
    extractionSteps.push(
      missing
        ? `Variant | Choice | ${whose} is not among the ${resolution.totalVariants} on the page; keeping the last price`
        : 'Variant | Choice | No variants found on the page; keeping the last price'
    );
    return false;
  }

  result.stockStatus = resolution.usesPageStock ? pageStock : resolution.stockStatus ?? 'unknown';
  result.stockUnknownReason = resolution.usesPageStock ? pageUnknownReason : resolution.stockUnknownReason;
  const labels = resolution.matchedVariants.slice(0, 3).map(v => v.label).join(', ');
  const soldOut = result.stockStatus === 'out_of_stock' || result.stockStatus === 'not_available';

  if (resolution.price && !soldOut) {
    result.price = resolution.price;
    result.selectedMethod = variantPriceMethod(resolution.strategy);
    result.priceCandidates = toOptionCandidates(resolution.matchedVariants, result.selectedMethod);
    if (!resolution.price.currency) {
      result.needsReview = true;
      result.reviewReason = 'missing_currency';
    }
    extractionSteps.push(
      `Variant | Choice | ${whose} (${labels}): ${result.stockStatus}, ${resolution.price.currency} ${resolution.price.price}`
    );
    return false;
  }
  if (resolution.hasVariantPrice || soldOut) {
    extractionSteps.push(`Variant | Choice | ${whose} (${labels}): ${result.stockStatus}, no current price`);
    return false;
  }

  result.priceCandidates = pageCandidates;
  extractionSteps.push(`Variant | Choice | ${whose} (${labels}): ${result.stockStatus}, using the page's price`);
  return true;
}

/**
 * A check of a product nobody chose a variant for, on a page that sells several.
 *
 * The tracked price identifies the option while one is still sold at it. Once it
 * has moved, any option could be the tracked one, so the last price is kept and
 * the user is asked. Does nothing when the price came from the retailer's own
 * rule: that names one element of the page, not one of the options.
 *
 * A bare price range is not ambiguous either. Its low end is what has always
 * been tracked for it.
 */
export function holdPriceOfOpenChoice(
  choice: VariantChoice,
  result: ScrapedProductWithVoting,
  anchorPrice: number | undefined,
  extractionSteps: string[]
): void {
  if (choice.by !== 'open' || !anchorPrice || !result.price) return;
  if (result.selectedMethod !== 'json-ld' && result.selectedMethod !== 'variant') return;
  if (choice.options.every(o => o.usesPageStock)) return;

  const kept = choice.options
    .filter(isPriced)
    .filter(o => pricesMatch(o.price, anchorPrice))
    .sort((a, b) => Math.abs(a.price - anchorPrice) - Math.abs(b.price - anchorPrice) || a.price - b.price)[0];
  if (kept) {
    if (!pricesMatch(result.price.price, kept.price)) {
      extractionSteps.push(`Variant | Choice | None made; staying with the option at ${kept.price}, not ${result.price.price}`);
      result.price = { price: kept.price, currency: kept.currency || result.price.currency };
    }
    return;
  }

  extractionSteps.push(
    `Variant | Choice | None made, and none of ${choice.options.length} options costs ${anchorPrice} any more; keeping the last price`
  );
  result.price = null;
  result.memberPrice = null;
  result.originalPrice = null;
  result.needsReview = true;
  result.reviewReason = 'multiple_options';
  result.failureReason = 'variant_choice_needed';
  result.unavailableReason = 'variant_choice_needed';
}
