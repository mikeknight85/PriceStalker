import { CheerioAPI } from 'cheerio';
import type { RetailerConfig } from '../../../../models/types';
import type { ExtractedVariant, VariantExtractionMode } from '../../../../types/variants';
import { extractSchemaVariants } from './schema';
import { extractJsonVariants, type AvailabilityPhrases } from './json';
import { extractDomVariants } from './dom';

export { extractSchemaVariants } from './schema';
export { extractJsonVariants, resolveDotPath } from './json';
export { extractDomVariants } from './dom';
export { matchVariants, resolveVariantScrape } from './matcher';
export { detectVariantConfigHeuristically, type HeuristicVariantDetectionResult } from './heuristic';

export interface ExtractVariantsOptions {
  currencyHint?: string;
  localeHint?: string;
  phrases?: AvailabilityPhrases;
}

export function extractVariants(
  $: CheerioAPI,
  rawHtml: string,
  domainConfig?: Partial<RetailerConfig>,
  options: ExtractVariantsOptions = {}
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

  return {
    strategy: 'schema',
    variants: extractSchemaVariants($, options.currencyHint, options.localeHint),
  };
}
