import { CheerioAPI } from 'cheerio';
import { CURRENCY_MAP } from '../../../utils/scraping/price/constants';

export const JSONLD_MAX_DEPTH = 64;

export const IGNORED_SCHEMA_KEYS: ReadonlySet<string> = new Set([
  'isRelatedTo',
  'isSimilarTo',
  'isAccessoryOrSparePartFor',
  'addOn',
  'review',
  'reviews',
  'breadcrumb',
  'shippingDetails',
  'hasMerchantReturnPolicy',
]);

export const IGNORED_SCHEMA_TYPES: ReadonlySet<string> = new Set([
  'itemlist',
  'breadcrumblist',
  'review',
  'offershippingdetails',
  'offeringshippingdetails',
  'merchantreturnpolicy',
  'deliverychargespecification',
  'faqpage',
]);

const UNSAFE_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * Checks whether a script element has an `application/ld+json` type attribute,
 * tolerating parameters such as `; charset=utf-8` and mixed casing.
 */
export function isJsonLdScript($: CheerioAPI, el: Parameters<CheerioAPI>[0]): boolean {
  return ($(el).attr('type') || '').toLowerCase().includes('application/ld+json');
}

/**
 * Strips leading UTF-8 BOMs and common CDATA/HTML comment wrappers around JSON-LD payloads.
 */
export function cleanJsonLdText(raw: string): string {
  let cleaned = raw.replace(/^\uFEFF/, '').trim();
  cleaned = cleaned
    .replace(/^(?:\/\*\s*<!\[CDATA\[\s*\*\/|(?:\/\/\s*)?<!\[CDATA\[|<!--)/, '')
    .replace(/(?:\/\*\s*\]\]>\s*\*\/|(?:\/\/\s*)?\]\]>|-->)$/, '')
    .trim();
  return cleaned;
}

/**
 * Extracts and parses all JSON-LD script blocks from a Cheerio document.
 */
export function parseJsonLdScripts($: CheerioAPI): unknown[] {
  const results: unknown[] = [];

  $('script').each((_, el) => {
    if (!isJsonLdScript($, el)) return;

    const raw = $(el).html() || '';
    const cleaned = cleanJsonLdText(raw);
    if (!cleaned) return;

    try {
      results.push(JSON.parse(cleaned));
    } catch (err) {
      if (err instanceof SyntaxError) {
        try {
          const sanitized = cleaned
            .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
            .replace(/,(?=\s*[}\]])/g, '');
          results.push(JSON.parse(sanitized));
        } catch {
          // Ignore malformed JSON-LD block
        }
      }
    }
  });

  return results;
}

/**
 * Normalizes a Schema.org type token by stripping URI/prefix forms and lowercasing.
 */
export function normalizeSchemaTypeToken(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/schema\.org\//i, '')
    .replace(/^schema:/i, '')
    .toLowerCase();
}

/**
 * Normalizes an `@type` field (string or array of strings) into lowercase tokens.
 */
export function normalizeSchemaTypes(rawType: unknown): string[] {
  if (typeof rawType === 'string') {
    const token = normalizeSchemaTypeToken(rawType);
    return token ? [token] : [];
  }
  if (Array.isArray(rawType)) {
    const tokens: string[] = [];
    for (const entry of rawType) {
      if (typeof entry === 'string') {
        const token = normalizeSchemaTypeToken(entry);
        if (token) tokens.push(token);
      }
    }
    return tokens;
  }
  return [];
}

/**
 * Checks whether an object's `@type` matches any target Schema.org type.
 */
export function hasSchemaType(obj: unknown, targetTypes: string | ReadonlyArray<string>): boolean {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const record = obj as Record<string, unknown>;
  const objTypes = normalizeSchemaTypes(record['@type']);
  if (objTypes.length === 0) return false;

  const targets = Array.isArray(targetTypes) ? targetTypes : [targetTypes];
  const normalizedTargets = new Set(targets.map(normalizeSchemaTypeToken).filter(Boolean));
  return objTypes.some(t => normalizedTargets.has(t));
}

/**
 * Returns true when an object carries `@type` values and every normalized type
 * is in `IGNORED_SCHEMA_TYPES`.
 */
export function isIgnoredSchemaNode(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const record = obj as Record<string, unknown>;
  const objTypes = normalizeSchemaTypes(record['@type']);
  if (objTypes.length === 0) return false;
  return objTypes.every(t => IGNORED_SCHEMA_TYPES.has(t));
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

/**
 * Resolves a direct key or dot/bracket path (e.g. `offers[0].price`) on a JSON-LD object,
 * returning both the resolved value and its immediate enclosing object when available.
 */
export function resolveJsonLdPathWithParent(
  obj: unknown,
  keyPath: string
): { value: unknown; parent: Record<string, unknown> | null; inheritedCurrency?: string } {
  if (!obj || typeof obj !== 'object' || !keyPath) {
    return { value: undefined, parent: null };
  }

  if (UNSAFE_PATH_SEGMENTS.has(keyPath)) {
    return { value: undefined, parent: null };
  }

  if (isPlainRecord(obj) && Object.prototype.hasOwnProperty.call(obj, keyPath) && obj[keyPath] !== undefined) {
    const ownCurrency = typeof obj.priceCurrency === 'string' && obj.priceCurrency.trim()
      ? obj.priceCurrency.trim()
      : undefined;
    return { value: obj[keyPath], parent: obj, inheritedCurrency: ownCurrency };
  }

  const normalized = keyPath.replace(/\[(\w+)\]/g, '.$1').replace(/^\./, '');
  const segments = normalized.split('.').filter(Boolean);
  if (segments.length === 0) {
    return { value: undefined, parent: null };
  }

  let current: unknown = obj;
  let parent: Record<string, unknown> | null = null;
  let inheritedCurrency: string | undefined;

  for (const seg of segments) {
    if (UNSAFE_PATH_SEGMENTS.has(seg) || current === null || current === undefined || typeof current !== 'object') {
      return { value: undefined, parent: null };
    }

    if (Array.isArray(current)) {
      if (!/^\d+$/.test(seg)) {
        return { value: undefined, parent: null };
      }
      const idx = Number(seg);
      if (idx < 0 || idx >= current.length) {
        return { value: undefined, parent: null };
      }
      parent = null;
      current = current[idx];
    } else {
      const record = current as Record<string, unknown>;
      if (typeof record.priceCurrency === 'string' && record.priceCurrency.trim()) {
        inheritedCurrency = record.priceCurrency.trim();
      }
      if (!Object.prototype.hasOwnProperty.call(record, seg)) {
        return { value: undefined, parent: null };
      }
      parent = record;
      current = record[seg];
    }
  }

  if (isPlainRecord(current) && typeof current.priceCurrency === 'string' && current.priceCurrency.trim()) {
    inheritedCurrency = current.priceCurrency.trim();
  }

  return { value: current, parent, inheritedCurrency };
}

/**
 * Resolves a direct key or dot/bracket path on a JSON-LD object.
 */
export function resolveJsonLdPath(obj: unknown, keyPath: string): unknown {
  return resolveJsonLdPathWithParent(obj, keyPath).value;
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&lt;': '<',
  '&gt;': '>',
  '&nbsp;': ' ',
};

/**
 * Decodes common named and numeric HTML entities in JSON-LD string fields.
 */
export function decodeBasicHtmlEntities(value: string): string {
  return value.replace(
    /&(?:amp|quot|#39|apos|lt|gt|nbsp);|&#(\d+);|&#x([0-9a-fA-F]+);/g,
    (match, dec, hex) => {
      if (dec !== undefined) {
        const cp = parseInt(dec, 10);
        if (cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      if (hex !== undefined) {
        const cp = parseInt(hex, 16);
        if (cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      return NAMED_HTML_ENTITIES[match] ?? match;
    }
  );
}

/**
 * Normalizes a Schema.org currency value, falling back to `fallback` for missing or ambiguous `$` values.
 */
export function normalizeSchemaCurrency(raw: unknown, fallback?: string): string {
  let currency = typeof raw === 'string' && raw.trim() ? raw.trim() : (fallback || '');
  if (currency === '$') {
    currency = fallback || '';
  } else {
    currency = CURRENCY_MAP[currency] || currency;
  }
  return currency;
}

/**
 * Builds an `@id` lookup index across all parsed JSON-LD root documents.
 * Pure `{ "@id": "..." }` stubs (single-key objects) do not overwrite fuller definitions.
 */
export function buildJsonLdIdIndex(roots: unknown[]): Map<string, Record<string, unknown>> {
  const index = new Map<string, Record<string, unknown>>();
  const visited = new WeakSet<object>();

  const walk = (node: unknown, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > JSONLD_MAX_DEPTH) return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, depth + 1);
      }
      return;
    }

    const record = node as Record<string, unknown>;
    const rawId = record['@id'];
    if (typeof rawId === 'string') {
      const id = rawId.trim();
      const keyCount = Object.keys(record).length;
      if (id && keyCount > 1) {
        const existing = index.get(id);
        if (!existing || keyCount > Object.keys(existing).length) {
          index.set(id, record);
        }
      }
    }

    for (const val of Object.values(record)) {
      walk(val, depth + 1);
    }
  };

  for (const root of roots) {
    walk(root, 0);
  }

  return index;
}

/**
 * Resolves a JSON-LD node (or `@id` stub) against an `@id` index with cycle protection.
 */
export function resolveJsonLdNode(
  node: unknown,
  idIndex?: ReadonlyMap<string, Record<string, unknown>>,
  visitedIds?: Set<string>
): Record<string, unknown> | null {
  if (!isPlainRecord(node)) return null;

  const rawId = node['@id'];
  if (idIndex && typeof rawId === 'string') {
    const id = rawId.trim();
    if (id) {
      if (visitedIds?.has(id)) return null;
      const indexed = idIndex.get(id);
      if (indexed && indexed !== node) {
        const nodeKeyCount = Object.keys(node).length;
        if (nodeKeyCount === 1) {
          return indexed;
        }
        if (Object.keys(indexed).length > nodeKeyCount) {
          return { ...indexed, ...node };
        }
      }
    }
  }

  return node;
}
