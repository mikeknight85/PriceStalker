import { CheerioAPI } from 'cheerio';
import type { RetailerConfig } from '../../../../models/types';
import type { ExtractedVariant, VariantExtractionMode } from '../../../../types/variants';
import { extractSchemaPriceRange, extractSchemaVariants } from './schema';
import { extractJsonVariants, type AvailabilityPhrases } from './json';
import { extractDomVariants } from './dom';

export { extractSchemaPriceRange, extractSchemaVariants } from './schema';
export { extractJsonVariants, resolveDotPath } from './json';
export { extractDomVariants } from './dom';
export { matchVariants, resolveVariantScrape, summariseMatches } from './matcher';
export { detectVariantConfigHeuristically, type HeuristicVariantDetectionResult } from './heuristic';

export interface ExtractVariantsOptions {
  currencyHint?: string;
  localeHint?: string;
  phrases?: AvailabilityPhrases;
  /** The tracked URL, which picks the right product when a page describes several. */
  pageUrl?: string;
}

/** Far above any real product, and a bound on what one odd page can cost. */
const MAX_VARIANTS = 2000;

/**
 * Drops an ID that several different variants share, such as the parent
 * product's SKU repeated on each. It identifies none of them, and storing it
 * would make two different choices look like the same listing.
 */
function dropAmbiguousIds(variants: ExtractedVariant[]): ExtractedVariant[] {
  const labels = new Map<string, Set<string>>();
  for (const v of variants) {
    if (!v.id) continue;
    const id = v.id.toLowerCase();
    labels.set(id, (labels.get(id) ?? new Set()).add(v.label.toLowerCase()));
  }
  return variants.map(v =>
    v.id && v.options.length > 0 && (labels.get(v.id.toLowerCase())?.size ?? 0) > 1 ? { ...v, id: undefined } : v
  );
}

function dedupe(variants: ExtractedVariant[]): ExtractedVariant[] {
  const seen = new Set<string>();
  return variants.filter(v => {
    const key = JSON.stringify([v.id?.toLowerCase(), v.label.toLowerCase(), v.options]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function extractVariants(
  $: CheerioAPI,
  rawHtml: string,
  domainConfig?: Partial<RetailerConfig>,
  options: ExtractVariantsOptions = {}
): { strategy: VariantExtractionMode; variants: ExtractedVariant[] } {
  const { strategy, variants } = readVariants($, rawHtml, domainConfig, options);
  return { strategy, variants: dropAmbiguousIds(dedupe(variants.slice(0, MAX_VARIANTS))) };
}

function readVariants(
  $: CheerioAPI,
  rawHtml: string,
  domainConfig: Partial<RetailerConfig> | undefined,
  options: ExtractVariantsOptions
): { strategy: VariantExtractionMode; variants: ExtractedVariant[] } {
  const variantConfig = domainConfig?.variant_config;
  const strategy: VariantExtractionMode = variantConfig?.mode || 'schema';

  if (strategy === 'json' && variantConfig?.json) {
    return {
      strategy: 'json',
      variants: extractJsonVariants(
        rawHtml,
        variantConfig.json,
        domainConfig,
        options.phrases,
        options.currencyHint,
        options.localeHint
      ),
    };
  }

  if (strategy === 'dom' && variantConfig?.dom) {
    return {
      strategy: 'dom',
      variants: extractDomVariants(
        $,
        variantConfig.dom,
        options.currencyHint,
        options.localeHint
      ),
    };
  }

  const variants = extractSchemaVariants($, options.currencyHint, options.localeHint, {
    priceKey: domainConfig?.jsonld_price_key || undefined,
    pageUrl: options.pageUrl,
  });
  return {
    strategy: 'schema',
    variants: variants.length > 0
      ? variants
      : extractSchemaPriceRange($, options.currencyHint, options.localeHint, options.pageUrl),
  };
}
