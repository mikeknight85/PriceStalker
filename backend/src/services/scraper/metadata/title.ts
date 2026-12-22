import { type CheerioAPI } from 'cheerio';
import { ScrapedProductWithVoting } from '../../../types/scraper';
import { RetailerConfig } from '../../../models';
import { settingsCache } from '../../../utils/cache';
import { extractRetailerName } from '../extractors/metadata';
import { extractMetaWithCandidates, findInJsonLd, evaluateMetadataSelectors } from './utils';
import { parseSelector } from '../core/selectors';
import { isGenericName } from '../../domain/product/utils/metadata';
import { decodeBasicHtmlEntities, resolveJsonLdPath } from '../extractors/jsonld-utils';

export async function extractProductTitle(
  $: CheerioAPI,
  domainConfig: RetailerConfig | undefined,
  extractionSteps: string[],
  result: ScrapedProductWithVoting
): Promise<void> {
  const siteSelectors = domainConfig?.name_selectors || [];
  const genericSelectors = await settingsCache.getNameSelectors() || [];
  
  let candidates = evaluateMetadataSelectors($, siteSelectors, genericSelectors, extractionSteps, 'Title', result.html || undefined);

  // When a DOM selector targets an element with multiple child elements (e.g.
  // <h1><span>Brand</span><span>Product</span></h1>), cheerio's .text()
  // concatenates them without spaces. Re-extract spaced text for plain CSS text selectors.
  const consumedIndicesBySelector = new Map<string, Set<number>>();
  for (const c of candidates) {
    if (!c.selector) continue;
    const parsed = parseSelector(c.selector);
    if (parsed.engine !== 'css' || parsed.method !== 'text' || parsed.modifier || !parsed.realSelector) {
      continue;
    }
    try {
      const targetVal = String(c.value || '').trim();
      let consumed = consumedIndicesBySelector.get(parsed.realSelector);
      if (!consumed) {
        consumed = new Set<number>();
        consumedIndicesBySelector.set(parsed.realSelector, consumed);
      }

      let matchedEl: any = null;
      $(parsed.realSelector).each((idx, el) => {
        if (matchedEl || consumed!.has(idx)) return;
        const cloned = $(el).clone();
        cloned.find('script, style, noscript').remove();
        if (cloned.text().trim() === targetVal) {
          consumed!.add(idx);
          matchedEl = el;
        }
      });

      if (matchedEl && $(matchedEl).children().length > 0) {
        const cleanedClone = $(matchedEl).clone();
        cleanedClone.find('script, style, noscript, svg, template').remove();
        const spaced = extractSpacedElementText($, cleanedClone.get(0));
        if (spaced) c.value = spaced;
      }
    } catch {}
  }
  
  result.nameCandidates = candidates;

  const settings = await settingsCache.getAISettings();
  const jsonLdNameKey = domainConfig?.jsonld_name_key || settings?.jsonld_name_key || 'name';

  // Check JSON-LD: prefer ProductGroup name over individual hasVariant Product names
  let foundProductGroupName = false;
  findInJsonLd($, 'ProductGroup', (obj) => {
    const val = resolveJsonLdPath(obj, jsonLdNameKey);
    if (val && typeof val === 'string') {
      const decoded = decodeBasicHtmlEntities(val.trim());
      if (decoded && !isGenericName(decoded)) {
        foundProductGroupName = true;
        result.nameCandidates?.push({ value: decoded, method: 'json-ld', confidence: 1.0 });
      }
    }
  });

  if (!foundProductGroupName) {
    findInJsonLd($, 'Product', (obj) => {
      const val = resolveJsonLdPath(obj, jsonLdNameKey);
      if (val && typeof val === 'string') {
        const decoded = decodeBasicHtmlEntities(val.trim());
        if (decoded) {
          result.nameCandidates?.push({ value: decoded, method: 'json-ld', confidence: 1.0 });
        }
      }
    });
  }

  const ogTitle = $('meta[property="og:title"]').attr('content');
  if (ogTitle) result.nameCandidates.push({ value: ogTitle, method: 'og:title', confidence: 0.8 });
  const pageTitle = $('title').text().trim();
  if (pageTitle) result.nameCandidates.push({ value: pageTitle, method: 'title', confidence: 0.7 });

  // Deduplication & Priority Sorting
  if (result.nameCandidates.length > 0) {
    const seen = new Set();
    result.nameCandidates = result.nameCandidates
      .sort((a, b) => {
        if (b.confidence !== a.confidence) return b.confidence - a.confidence;
        // Prioritize canonical schema.org Product data over DOM matches on confidence ties (issue #279)
        if (a.method === 'json-ld' && b.method !== 'json-ld') return -1;
        if (b.method === 'json-ld' && a.method !== 'json-ld') return 1;
        return 0;
      })
      .filter(c => {
        const val = String(c.value || '').trim();
        if (!val || isGenericName(val) || seen.has(val.toLowerCase())) return false;
        seen.add(val.toLowerCase());
        return true;
      });
    
    extractionSteps.push(`Extract | Title | Found ${result.nameCandidates.length} unique candidates`);
  }

  if (!result.name) {
    const rawCandidates = [
      ...(result.nameCandidates || []).map(c => String(c.value || '')),
      ...(!isGenericName(pageTitle) ? [pageTitle] : []),
    ];

    const retailerResult = await extractRetailerName($, domainConfig || undefined);
    result.retailerName = retailerResult.name;
    result.retailerNameCandidates = retailerResult.candidates;
    const retailerName = retailerResult.name;

    for (const raw of rawCandidates) {
      if (!raw.trim()) continue;
      const cleaned = cleanProductTitle(raw, retailerName, domainConfig?.domain);
      if (cleaned && !isGenericName(cleaned)) {
        result.name = cleaned;
        break;
      }
    }
  } else if (isGenericName(result.name)) {
    result.name = null;
  }
}

const SIZE_OR_PACK_RE =
  /^\d+(?:\.\d+)?\s*(?:x\s*\d+(?:\.\d+)?\s*)?(?:m?g|kg|ml|l|litres?|liters?|oz|lb|lbs|gb|tb|mb|pack|pk|pcs|pieces?|cans?|bottles?|caps(?:ules?)?|tablets?|tabs?|sachets?|bags?|rolls?|sheets?|count|ct|ea|each|cm|mm|m|in|inch|inches|ft|w|v|mah|hz)\b/i;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildRetailerTokens(retailerName?: string | null, domain?: string | null): string[] {
  const tokens = new Set<string>();
  for (const raw of [retailerName, domain]) {
    if (!raw) continue;
    const lower = raw.trim().toLowerCase();
    if (lower.length >= 2) tokens.add(lower);
    const base = lower.replace(/^www\./, '').split('.')[0];
    if (base && base.length >= 3) tokens.add(base);
  }
  return Array.from(tokens);
}

/**
 * Strips storefront/site suffixes on pipe/dash-like title separators (`|`, `—`, `–`)
 * and exact retailer-name segments on `-`, while leaving hyphenated product names untouched.
 */
export function cleanProductTitle(
  rawName: string,
  retailerName?: string | null,
  domain?: string | null
): string {
  let title = rawName.replace(/\s+/g, ' ').trim();
  if (!title) return '';

  const tokens = buildRetailerTokens(retailerName, domain);

  const matchesRetailerSuffix = (segment: string): boolean => {
    const lower = segment.trim().toLowerCase();
    const alnum = lower.replace(/[^a-z0-9]/g, '');
    return tokens.some(token => {
      const boundaryRe = new RegExp(`(?<![a-z0-9])${escapeRegex(token)}(?![a-z0-9])`, 'i');
      if (boundaryRe.test(lower)) return true;
      const tokenAlnum = token.replace(/[^a-z0-9]/g, '');
      return tokenAlnum.length >= 4 && alnum.includes(tokenAlnum);
    });
  };

  const matchesLeadingRetailer = (segment: string): boolean => {
    const lower = segment.trim().toLowerCase();
    const stripped = lower
      .replace(/(?:\s+(?:australia|au|nz|uk|usa|us|ca|canada|online|store|shop|official|com|co))+$/i, '')
      .trim();
    const segAlnum = stripped.replace(/[^a-z0-9]/g, '');
    return tokens.some(token => {
      if (lower === token || stripped === token) return true;
      const tokenAlnum = token.replace(/[^a-z0-9]/g, '');
      return tokenAlnum.length >= 2 && segAlnum === tokenAlnum;
    });
  };

  // 1. Strip segments matching the retailer name/domain on pipe/em-dash/en-dash,
  //    and only strip ` - ` when the trailing segment matches the retailer name/domain
  //    or the leading segment IS the retailer name itself.
  for (const sep of [' | ', ' — ', ' – ']) {
    if (!title.includes(sep)) continue;
    const parts = title.split(sep);
    while (parts.length > 1 && matchesRetailerSuffix(parts[parts.length - 1])) {
      const next = parts.slice(0, -1).join(sep).trim();
      if (isGenericName(next)) return '';
      parts.pop();
      title = next;
    }
    while (parts.length > 1 && matchesLeadingRetailer(parts[0])) {
      const next = parts.slice(1).join(sep).trim();
      if (isGenericName(next)) return '';
      parts.shift();
      title = next;
    }
  }

  if (title.includes(' - ')) {
    const parts = title.split(' - ');
    while (parts.length > 1 && matchesRetailerSuffix(parts[parts.length - 1])) {
      const next = parts.slice(0, -1).join(' - ').trim();
      if (isGenericName(next)) return '';
      parts.pop();
      title = next;
    }
    if (parts.length > 1 && retailerName && matchesLeadingRetailer(parts[0])) {
      const next = parts.slice(1).join(' - ').trim();
      if (isGenericName(next)) return '';
      title = next;
    }
  }

  // 2. Pipe / em-dash / en-dash suffixes in page titles are almost always site,
  //    category, or tagline noise (e.g. "Widget Pro | Electronics | Best Deals"),
  //    unless a trailing segment is a weight, size, or pack count (e.g. "265g").
  for (const sep of [' | ', ' — ', ' – ']) {
    if (!title.includes(sep)) continue;
    const parts = title.split(sep);
    while (parts.length > 1 && !SIZE_OR_PACK_RE.test(parts[parts.length - 1].trim())) {
      const next = parts.slice(0, -1).join(sep).trim();
      if (isGenericName(next)) return '';
      if (next.length < 4) break;
      parts.pop();
      title = next;
    }
  }

  // 3. Colon-separated trailing retailer suffix (e.g. "Product: Category: Amazon.com.au").
  if (title.includes(': ') && tokens.length > 0) {
    const parts = title.split(': ');
    if (parts.length > 1 && matchesRetailerSuffix(parts[parts.length - 1])) {
      parts.pop();
      const next = parts.join(': ').trim();
      if (next.length >= 4 && !isGenericName(next)) {
        title = next;
      }
    }
  }

  return title.trim();
}

const IGNORED_HEADING_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template']);
const NO_SPACE_BEFORE_RE = /^[,.;:!?)\]®™℠°]/;

function extractSpacedElementText($: CheerioAPI, node: any): string {
  if (!node) return '';
  if (node.type === 'comment') return '';
  if (node.type === 'text') return String(node.data || '').replace(/\s+/g, ' ').trim();
  const tagName = typeof node.name === 'string' ? node.name.toLowerCase() : '';
  if (IGNORED_HEADING_TAGS.has(tagName)) return '';
  if (!Array.isArray(node.children)) return $(node).text().replace(/\s+/g, ' ').trim();

  let out = '';
  for (const child of node.children) {
    const childTag = typeof child?.name === 'string' ? child.name.toLowerCase() : '';
    const part = extractSpacedElementText($, child);
    if (!part) continue;
    if (!out) {
      out = part;
    } else if (childTag === 'sup' || childTag === 'sub' || NO_SPACE_BEFORE_RE.test(part)) {
      out += part;
    } else {
      out += ` ${part}`;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}
