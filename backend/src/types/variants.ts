import type { StockStatus } from './scraper';

export type VariantExtractionMode = 'schema' | 'json' | 'dom';

export type JsonVariantSourceType = 'css' | 'regex' | 'raw';

export interface JsonVariantConfig {
  sourceType: JsonVariantSourceType;
  source?: string;
  variantsPath?: string;
  optionPaths: string[];
  availabilityPath: string;
  pricePath?: string;
  priceMapPath?: string;
  priceKeyPath?: string;
  priceDivisor?: number;
  idPath?: string;
}

export interface DomVariantConfig {
  elementSelector: string;
  labelSelector?: string;
  outOfStockRule: string;
  priceSelector?: string;
  idSelector?: string;
}

export interface RetailerVariantConfig {
  mode: VariantExtractionMode;
  json?: JsonVariantConfig;
  dom?: DomVariantConfig;
}

export interface VariantTarget {
  variantId?: string | null;
  variantOptions?: string[] | null;
  variantLabel?: string | null;
}

export interface ExtractedVariant {
  id?: string;
  label: string;
  options: string[];
  stockStatus: StockStatus;
  inStock: boolean;
  price?: number | null;
  currency?: string | null;
}

export interface VariantResolutionResult {
  status: 'matched' | 'no_match' | 'no_variants_found';
  strategy: VariantExtractionMode;
  totalVariants: number;
  matchedVariants: ExtractedVariant[];
  stockStatus?: StockStatus;
  price?: { price: number; currency: string } | null;
  hasVariantPrice: boolean;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (match, dec) => {
      const cp = Number(dec);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    })
    .replace(/&#x([0-9a-f]+);/gi, (match, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    });
}

/**
 * Normalizes a variant option token for comparison: decodes HTML entities,
 * trims, lowercases, and removes whitespace, hyphens, and underscores so
 * "x-large", "x_large", "XLarge", and "X Large" all normalize to "xlarge",
 * while "Small" ("small") never matches "X Small" ("xsmall").
 */
export function normalizeVariantToken(raw: string): string {
  return decodeHtmlEntities(raw).trim().toLowerCase().replace(/[\s\-_]+/g, '');
}

/**
 * Splits combined option strings (e.g. "Small / Black", "Small, Black", "S - Red")
 * without splitting inside hyphenated words like "x-large".
 */
export function splitOptionTokens(raw: string): string[] {
  return raw
    .split(/\s*(?:\/|\||,|·|•|\s-\s)\s*/)
    .map(part => part.trim())
    .filter(Boolean);
}

/**
 * Normalizes user-supplied variant options (array or comma-separated string)
 * into a deduplicated array of trimmed non-empty strings, or null when empty.
 */
export function normalizeVariantOptions(input: unknown): string[] | null {
  let rawItems: string[] = [];
  if (Array.isArray(input)) {
    rawItems = input
      .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
      .flatMap(v => splitOptionTokens(String(v)));
  } else if (typeof input === 'string') {
    rawItems = splitOptionTokens(input);
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of rawItems) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const norm = normalizeVariantToken(trimmed);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    result.push(trimmed);
  }

  return result.length > 0 ? result : null;
}

/**
 * Builds the canonical `variant_key` stored on `products` for uniqueness and lookup.
 */
export function buildVariantKey(target?: VariantTarget | null): string {
  if (!target) return '';
  const id = typeof target.variantId === 'string' ? target.variantId.trim() : '';
  if (id) {
    return `id:${id.toLowerCase()}`;
  }
  const options = normalizeVariantOptions(target.variantOptions);
  if (options && options.length > 0) {
    const normalized = [...new Set(options.map(normalizeVariantToken))].filter(Boolean).sort();
    if (normalized.length > 0) {
      return `opts:${normalized.join('|')}`;
    }
  }
  return '';
}

export function hasVariantTarget(target?: VariantTarget | null): boolean {
  return buildVariantKey(target) !== '';
}

export function formatVariantDisplayLabel(target?: VariantTarget | null): string | null {
  if (!target) return null;
  if (typeof target.variantLabel === 'string' && target.variantLabel.trim()) {
    return target.variantLabel.trim();
  }
  const options = normalizeVariantOptions(target.variantOptions);
  if (options && options.length > 0) {
    return options.join(' / ');
  }
  if (typeof target.variantId === 'string' && target.variantId.trim()) {
    return target.variantId.trim();
  }
  return null;
}
