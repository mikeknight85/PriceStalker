import type { StockStatus } from './scraper';
import type { StockUnknownReason } from './availability';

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
  /** The variant's own page, when the source states one. Used to match the tracked URL. */
  url?: string;
  /** The availability value as the page wrote it, kept so an unrecognised one can be reported. */
  availabilityText?: string;
  /** The source says nothing about this option's stock, so the page's status applies. */
  usesPageStock?: boolean;
}

/** The identity of a variant, as stored on a product and sent by the price dialog. */
export interface VariantIdentity {
  variant_options: string[] | null;
  variant_id: string | null;
  variant_label: string | null;
}

/**
 * Which variant a scrape is about, in order of precedence:
 *
 * - `user`: the user picked one. Only ever that one is tracked.
 * - `url`: nobody picked, but the tracked URL names one.
 * - `open`: nobody picked and the page sells several at different prices.
 * - `none`: the page has nothing to choose between.
 *
 * Decided in `arbitrators/variant-choice.ts` and nowhere else.
 */
export type VariantChoice =
  | { by: 'user'; resolution: VariantResolutionResult }
  | { by: 'url'; resolution: VariantResolutionResult }
  | { by: 'open'; options: ExtractedVariant[] }
  | { by: 'none' };

export interface VariantResolutionResult {
  status: 'matched' | 'no_match' | 'no_variants_found';
  strategy: VariantExtractionMode;
  totalVariants: number;
  matchedVariants: ExtractedVariant[];
  stockStatus?: StockStatus;
  /** Why `stockStatus` is unknown, when it is. */
  stockUnknownReason?: StockUnknownReason;
  /** The source carries no stock of its own for this variant. */
  usesPageStock?: boolean;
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
 * while "Small" ("small") never matches "X Small" ("xsmall"). A separator
 * between two digits is kept, so "1-5" is not "15".
 */
export function normalizeVariantToken(raw: string): string {
  return decodeHtmlEntities(raw)
    .trim()
    .toLowerCase()
    .replace(/(?<=\d)[\s\-_]+(?=\d)/g, '~')
    .replace(/[\s\-_]+/g, '');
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

/** The columns a chosen variant is stored in. */
export function toVariantIdentity(target?: VariantTarget | null): VariantIdentity & { variant_key: string } {
  const variant_id = target?.variantId?.trim() || null;
  const variant_options = normalizeVariantOptions(target?.variantOptions);
  const normalized: VariantTarget = {
    variantId: variant_id,
    variantOptions: variant_options,
    variantLabel: target?.variantLabel?.trim() || null,
  };
  return {
    variant_id,
    variant_options,
    variant_label: formatVariantDisplayLabel(normalized),
    variant_key: buildVariantKey(normalized),
  };
}

/** Reads a variant from an API request or a product row; undefined when none is named. */
export function readVariantTarget(source: {
  variant_id?: unknown;
  variant_options?: unknown;
  variant_label?: unknown;
}): VariantTarget | undefined {
  const target: VariantTarget = {
    variantId: typeof source.variant_id === 'string' ? source.variant_id.trim().slice(0, 500) || null : null,
    variantOptions: normalizeVariantOptions(source.variant_options)?.slice(0, 20) ?? null,
    variantLabel: typeof source.variant_label === 'string' ? source.variant_label.trim().slice(0, 200) || null : null,
  };
  return hasVariantTarget(target) ? target : undefined;
}
