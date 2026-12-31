import * as cheerio from 'cheerio';
import type { RetailerConfig } from '../../../../models/types';
import type { StockStatus } from '../../../../types/scraper';
import type { ExtractedVariant, JsonVariantConfig } from '../../../../types/variants';
import { splitOptionTokens } from '../../../../types/variants';
import { parsePrice } from '../../../../utils/scraping/priceParser';
import { parseAvailability } from '../stock/schema';

export interface AvailabilityPhrases {
  pre: string[];
  oos: string[];
  is: string[];
  member?: string[];
}

const MAX_PATH_NODES = 20_000;

/**
 * Traverses a JSON value using dot-separated path segments with `*` wildcard support
 * for both arrays and plain objects (e.g. `options.*.value.*.label` or `attributes.*`).
 */
export function resolveDotPath(root: unknown, path?: string): unknown[] {
  const trimmed = path?.trim();
  if (!trimmed) {
    return root === undefined ? [] : [root];
  }

  const segments = trimmed.split('.').filter(Boolean);
  let current: unknown[] = [root];

  for (const segment of segments) {
    const next: unknown[] = [];
    for (const node of current) {
      if (node === null || node === undefined) continue;
      if (segment === '*') {
        if (Array.isArray(node)) {
          for (const entry of node) next.push(entry);
        } else if (typeof node === 'object') {
          for (const entry of Object.values(node)) next.push(entry);
        }
      } else if (Array.isArray(node)) {
        const idx = Number(segment);
        if (Number.isInteger(idx) && idx >= 0 && idx < node.length) {
          next.push(node[idx]);
        }
      } else if (typeof node === 'object') {
        // Own properties only: a path must not reach into the prototype.
        if (Object.prototype.hasOwnProperty.call(node, segment)) {
          next.push((node as Record<string, unknown>)[segment]);
        }
      }
    }
    // Nested wildcards multiply, and a storefront payload can be several MB.
    current = next.length > MAX_PATH_NODES ? next.slice(0, MAX_PATH_NODES) : next;
    if (current.length === 0) break;
  }

  return current;
}

function flattenScalars(values: unknown[]): string[] {
  const out: string[] = [];
  for (const val of values) {
    if (val === null || val === undefined) continue;
    if (Array.isArray(val)) {
      out.push(...flattenScalars(val));
    } else if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      const str = String(val).trim();
      if (str) out.push(str);
    }
  }
  return out;
}

function parseJsonAvailability(
  rawValues: unknown[],
  domainConfig?: Partial<RetailerConfig>,
  phrases?: AvailabilityPhrases
): StockStatus {
  const prePhrases = (domainConfig?.pre_order_phrases?.length ? domainConfig.pre_order_phrases : phrases?.pre) || [];
  const oosPhrases = (domainConfig?.out_of_stock_phrases?.length ? domainConfig.out_of_stock_phrases : phrases?.oos) || [];
  const isPhrases = (domainConfig?.in_stock_phrases?.length ? domainConfig.in_stock_phrases : phrases?.is) || [];
  const memberPhrases = (domainConfig?.member_only_phrases?.length ? domainConfig.member_only_phrases : phrases?.member) || [];

  for (const val of rawValues) {
    if (val === null || val === undefined) continue;
    if (typeof val === 'boolean') {
      return val ? 'in_stock' : 'out_of_stock';
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val > 0 ? 'in_stock' : 'out_of_stock';
    }
    const str = String(val).trim();
    if (!str) continue;

    if (/^-?\d+(?:\.\d+)?$/.test(str)) {
      return Number(str) > 0 ? 'in_stock' : 'out_of_stock';
    }

    const lower = str.toLowerCase();
    if (lower === 'true') return 'in_stock';
    if (lower === 'false') return 'out_of_stock';

    const schemaStatus = parseAvailability(str);
    if (schemaStatus) return schemaStatus;

    // Retailer / global phrase rules (Member -> Pre-Order -> Out of Stock -> In Stock)
    if (memberPhrases.some(p => lower.includes(p.toLowerCase()))) return 'member_only';
    if (prePhrases.some(p => lower.includes(p.toLowerCase()))) return 'pre_order';
    if (oosPhrases.some(p => lower.includes(p.toLowerCase()))) return 'out_of_stock';
    if (isPhrases.some(p => lower.includes(p.toLowerCase()))) return 'in_stock';
  }

  return 'unknown';
}

function extractRawJsonString(html: string, config: JsonVariantConfig): string | null {
  if (config.sourceType === 'raw') {
    return html.trim() || null;
  }

  const source = config.source?.trim();
  if (!source) return null;

  if (config.sourceType === 'regex') {
    try {
      let pattern = source;
      let flags = 's';
      if (source.startsWith('/') && source.lastIndexOf('/') > 0) {
        const lastSlash = source.lastIndexOf('/');
        pattern = source.slice(1, lastSlash);
        flags = source.slice(lastSlash + 1) || 's';
      } else if (source.startsWith('~') && source.endsWith('~') && source.length > 2) {
        pattern = source.slice(1, -1);
      }
      const regex = new RegExp(pattern, flags);
      const match = regex.exec(html);
      return match ? (match[1] || match[0]) : null;
    } catch {
      return null;
    }
  }

  // CSS selector (supports `selector|attr` and `selector::attr(attr)`)
  try {
    const $raw = cheerio.load(html);
    let selector = source;
    let attrName: string | undefined;

    const attrFnMatch = source.match(/^(.*?)::attr\(([^)]+)\)\s*$/i);
    if (attrFnMatch) {
      selector = attrFnMatch[1].trim();
      attrName = attrFnMatch[2].trim();
    } else if (source.includes('|')) {
      const pipeIdx = source.lastIndexOf('|');
      const candidateAttr = source.slice(pipeIdx + 1).trim();
      if (candidateAttr && !/[\s.#[\]>+~]/.test(candidateAttr)) {
        selector = source.slice(0, pipeIdx).trim();
        attrName = candidateAttr;
      }
    }

    const $el = $raw(selector).first();
    if ($el.length === 0) return null;

    if (attrName) {
      return $el.attr(attrName)?.trim() || null;
    }
    return ($el.html() || $el.text()).trim() || null;
  } catch {
    return null;
  }
}

/** A price with decimals is already in major units, whatever the divisor says. */
function toMajorUnits(price: number, divisor: number): number {
  return Number.isInteger(price) ? price / divisor : price;
}

function extractNumericPriceFromValues(
  priceVals: unknown[],
  divisor: number,
  currencyHint?: string,
  localeHint?: string
): { price: number | null; currency: string | null } {
  let currency: string | null = currencyHint || null;
  for (const pv of priceVals) {
    if (typeof pv === 'number' && Number.isFinite(pv) && pv > 0) {
      return { price: toMajorUnits(pv, divisor), currency };
    }
    if (typeof pv === 'string' && pv.trim()) {
      if (/^\d+(?:\.\d+)?$/.test(pv.trim())) {
        const num = Number(pv.trim());
        if (Number.isFinite(num) && num > 0) {
          return { price: toMajorUnits(num, divisor), currency };
        }
      }
      const parsed = parsePrice(pv, currencyHint, localeHint);
      if (parsed && parsed.price > 0) {
        return { price: parsed.price / divisor, currency: parsed.currency || currency };
      }
    }
    if (pv && typeof pv === 'object' && !Array.isArray(pv)) {
      const obj = pv as Record<string, unknown>;
      const nested = obj.price ?? obj.amount ?? obj.raw ?? obj.value;
      if (nested !== undefined) {
        const res = extractNumericPriceFromValues([nested], divisor, currencyHint, localeHint);
        if (res.price !== null) return res;
      }
    }
  }
  return { price: null, currency };
}

export function extractJsonVariants(
  rawHtml: string,
  config: JsonVariantConfig,
  domainConfig?: Partial<RetailerConfig>,
  phrases?: AvailabilityPhrases,
  currencyHint?: string,
  localeHint?: string
): ExtractedVariant[] {
  const jsonText = extractRawJsonString(rawHtml, config);
  if (!jsonText) return [];

  let payload: unknown;
  try {
    payload = JSON.parse(jsonText);
  } catch {
    return [];
  }

  const resolvedRoots = resolveDotPath(payload, config.variantsPath);
  const items: unknown[] = [];
  for (const r of resolvedRoots) {
    if (Array.isArray(r)) {
      for (const entry of r) items.push(entry);
    } else if (r && typeof r === 'object') {
      items.push(r);
    }
  }

  if (items.length === 0) return [];

  const variants: ExtractedVariant[] = [];
  const divisor =
    typeof config.priceDivisor === 'number' && Number.isFinite(config.priceDivisor) && config.priceDivisor > 0
      ? config.priceDivisor
      : 1;

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;

    const options: string[] = [];
    const seenOpts = new Set<string>();
    for (const optPath of config.optionPaths || []) {
      const vals = flattenScalars(resolveDotPath(item, optPath));
      for (const val of vals) {
        for (const token of splitOptionTokens(val)) {
          const key = token.toLowerCase();
          if (!seenOpts.has(key)) {
            seenOpts.add(key);
            options.push(token);
          }
        }
      }
    }

    const idValues = config.idPath ? flattenScalars(resolveDotPath(item, config.idPath)) : [];
    const id = idValues[0] || undefined;

    const label = options.length > 0 ? options.join(' / ') : id || '';
    if (!label && !id) continue;

    const availValues = config.availabilityPath ? resolveDotPath(item, config.availabilityPath) : [];
    const stockStatus = parseJsonAvailability(availValues, domainConfig, phrases);
    const availabilityText = flattenScalars(availValues)[0];

    let price: number | null = null;
    let currency: string | null = currencyHint || null;
    if (config.pricePath) {
      const priceVals = resolveDotPath(item, config.pricePath);
      const parsedPrice = extractNumericPriceFromValues(priceVals, divisor, currencyHint, localeHint);
      price = parsedPrice.price;
      currency = parsedPrice.currency || currency;
    }

    if (price === null && config.priceMapPath && config.priceKeyPath) {
      const lookupKeys = flattenScalars(resolveDotPath(item, config.priceKeyPath));
      if (lookupKeys.length > 0) {
        const mapRoots = resolveDotPath(payload, config.priceMapPath);
        const mapCandidates: unknown[] = [];
        for (const mr of mapRoots) {
          if (mr && typeof mr === 'object' && !Array.isArray(mr)) {
            const map = mr as Record<string, unknown>;
            if (Object.prototype.hasOwnProperty.call(map, lookupKeys[0])) mapCandidates.push(map[lookupKeys[0]]);
          }
        }
        const parsedMapPrice = extractNumericPriceFromValues(mapCandidates, divisor, currencyHint, localeHint);
        price = parsedMapPrice.price;
        currency = parsedMapPrice.currency || currency;
      }
    }

    variants.push({
      id,
      label: label || id || 'Variant',
      options,
      stockStatus,
      inStock: stockStatus === 'in_stock',
      price,
      currency,
      ...(availabilityText ? { availabilityText } : {}),
    });
  }

  return variants;
}
