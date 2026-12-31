import * as cheerio from 'cheerio';
import type { RetailerConfig } from '../../../../models/types';
import type { ExtractedVariant, JsonVariantConfig, RetailerVariantConfig } from '../../../../types/variants';
import { extractSchemaVariants } from './schema';
import { extractJsonVariants, type AvailabilityPhrases } from './json';

export interface HeuristicVariantDetectionResult {
  config: RetailerVariantConfig;
  variants: ExtractedVariant[];
}

const OPTION_CANDIDATE_KEYS = ['size', 'colour', 'color', 'style', 'option1', 'option2', 'option3', 'label', 'name', 'title'];
/** Every product in a "you may also like" list has these, so they do not make it a list of variants. */
const GENERIC_OPTION_KEYS = new Set(['label', 'name', 'title']);
const AVAILABILITY_CANDIDATE_KEYS = [
  'isBuyable',
  'available',
  'inStock',
  'isInStock',
  'is_in_stock',
  'stockStatus',
  'inventory_quantity',
  'quantity',
  'qty',
  'stock',
];
const PRICE_CANDIDATE_KEYS = ['price', 'salePrice', 'currentPrice', 'display_price', 'amount'];
const ID_CANDIDATE_KEYS = ['id', 'sku', 'variantId', 'variation_id', 'variant_id'];

function findMatchingKey(obj: Record<string, unknown>, candidates: string[]): string | undefined {
  const keys = Object.keys(obj);
  for (const candidate of candidates) {
    const match = keys.find(k => k.toLowerCase() === candidate.toLowerCase());
    if (match) return match;
  }
  return undefined;
}

function findNextDataVariantConfig(rawHtml: string): JsonVariantConfig | null {
  try {
    const $ = cheerio.load(rawHtml);
    const nextScript = $('script#__NEXT_DATA__').first();
    if (nextScript.length === 0) return null;
    const jsonText = (nextScript.html() || nextScript.text()).trim();
    if (!jsonText) return null;
    const root = JSON.parse(jsonText);

    const MAX_DEPTH = 16;
    let best: { path: string; config: JsonVariantConfig; score: number } | null = null;

    const walk = (node: unknown, segments: string[], depth: number) => {
      if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return;

      if (Array.isArray(node)) {
        if (node.length >= 2 && node.every(item => item && typeof item === 'object' && !Array.isArray(item))) {
          const sample = node[0] as Record<string, unknown>;
          const availKey = findMatchingKey(sample, AVAILABILITY_CANDIDATE_KEYS);
          const optionKeys = OPTION_CANDIDATE_KEYS
            .map(c => findMatchingKey(sample, [c]))
            .filter((k): k is string => Boolean(k))
            .slice(0, 3);

          if (availKey && optionKeys.some(key => !GENERIC_OPTION_KEYS.has(key.toLowerCase()))) {
            const priceKey = findMatchingKey(sample, PRICE_CANDIDATE_KEYS);
            const idKey = findMatchingKey(sample, ID_CANDIDATE_KEYS);
            const wildcardPath = segments.map(s => (/^\d+$/.test(s) ? '*' : s)).join('.');
            const score = node.length + optionKeys.length * 2 + (priceKey ? 2 : 0) + (idKey ? 1 : 0);

            if (!best || score > best.score) {
              best = {
                path: wildcardPath,
                score,
                config: {
                  sourceType: 'css',
                  source: 'script#__NEXT_DATA__',
                  variantsPath: wildcardPath,
                  optionPaths: optionKeys,
                  availabilityPath: availKey,
                  ...(priceKey ? { pricePath: priceKey } : {}),
                  ...(idKey ? { idPath: idKey } : {}),
                },
              };
            }
          }
        }

        for (let i = 0; i < Math.min(node.length, 25); i++) {
          walk(node[i], [...segments, String(i)], depth + 1);
        }
        return;
      }

      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (v && typeof v === 'object') {
          walk(v, [...segments, k], depth + 1);
        }
      }
    };

    walk(root, [], 0);
    return best ? (best as { config: JsonVariantConfig }).config : null;
  } catch {
    return null;
  }
}

/**
 * Deterministically detects a working variant extraction strategy from HTML
 * for common storefront patterns (Schema.org, WooCommerce, Shopify, Next.js).
 */
export function detectVariantConfigHeuristically(
  rawHtml: string,
  domainConfig?: Partial<RetailerConfig>,
  options: { currencyHint?: string; localeHint?: string; phrases?: AvailabilityPhrases } = {}
): HeuristicVariantDetectionResult | null {
  if (!rawHtml || !rawHtml.trim()) return null;

  const $ = cheerio.load(rawHtml);

  // 1. Schema.org default
  const schemaVariants = extractSchemaVariants($, options.currencyHint, options.localeHint);
  if (schemaVariants.length > 0) {
    return {
      config: { mode: 'schema' },
      variants: schemaVariants,
    };
  }

  // 2. WooCommerce form.variations_form[data-product_variations]
  const wooSelectors = ['form.variations_form|data-product_variations', '[data-product_variations]|data-product_variations'];
  for (const source of wooSelectors) {
    const jsonCfg: JsonVariantConfig = {
      sourceType: 'css',
      source,
      variantsPath: '',
      optionPaths: ['attributes.*'],
      availabilityPath: 'is_in_stock',
      pricePath: 'display_price',
      idPath: 'variation_id',
    };
    const variants = extractJsonVariants(rawHtml, jsonCfg, domainConfig, options.phrases, options.currencyHint, options.localeHint);
    if (variants.length > 0) {
      return { config: { mode: 'json', json: jsonCfg }, variants };
    }
  }

  // 3. Shopify embedded product JSON
  const shopifySelectors: string[] = [];
  if ($('script[data-product-json]').length > 0) shopifySelectors.push('script[data-product-json]');
  const productJsonScript = $('script[id^="ProductJson-"]').first();
  if (productJsonScript.length > 0) {
    const id = productJsonScript.attr('id');
    if (id) shopifySelectors.push(`script#${id}`);
  }
  for (const source of shopifySelectors) {
    for (const optionPaths of [['option1', 'option2', 'option3'], ['title']]) {
      const jsonCfg: JsonVariantConfig = {
        sourceType: 'css',
        source,
        variantsPath: 'variants',
        optionPaths,
        availabilityPath: 'available',
        pricePath: 'price',
        priceDivisor: 100,
        idPath: 'id',
      };
      const variants = extractJsonVariants(rawHtml, jsonCfg, domainConfig, options.phrases, options.currencyHint, options.localeHint);
      if (variants.length > 0) {
        return { config: { mode: 'json', json: jsonCfg }, variants };
      }
    }
  }

  // 4. Next.js __NEXT_DATA__
  const nextJsonCfg = findNextDataVariantConfig(rawHtml);
  if (nextJsonCfg) {
    const variants = extractJsonVariants(rawHtml, nextJsonCfg, domainConfig, options.phrases, options.currencyHint, options.localeHint);
    if (variants.length > 0) {
      return { config: { mode: 'json', json: nextJsonCfg }, variants };
    }
  }

  return null;
}
