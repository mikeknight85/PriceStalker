import { CheerioAPI } from 'cheerio';
import { ExtractionCandidate } from '../../../../types/scraper';
import { logger } from '../../../../utils/system/logger';
import {
  JSONLD_MAX_DEPTH,
  buildJsonLdIdIndex,
  hasSchemaType,
  isIgnoredSchemaNode,
  normalizeSchemaTypes,
  parseJsonLdScripts,
  resolveJsonLdNode,
} from '../jsonld-utils';

const ORG_TYPES: ReadonlySet<string> = new Set([
  'organization',
  'onlinestore',
  'store',
  'localbusiness',
  'corporation',
  'departmentstore',
  'electronicsstore',
  'hardwarestore',
  'retailstore',
  'homegoodsstore',
  'clothingstore',
  'sportinggoodsstore',
  'grocerystore',
  'autodealer',
]);

function extractNamedEntity(
  val: unknown,
  idIndex?: ReadonlyMap<string, Record<string, unknown>>
): string | null {
  if (!val) return null;
  if (typeof val === 'string') return val.trim() || null;
  const resolved = resolveJsonLdNode(val, idIndex);
  if (resolved) {
    const name = resolved.name;
    if (typeof name === 'string' && name.trim()) return name.trim();
  }
  return null;
}

function collectOfferSellers(
  offersRaw: unknown,
  out: string[],
  idIndex?: ReadonlyMap<string, Record<string, unknown>>,
  visited: Set<object> = new Set()
): void {
  const offers = Array.isArray(offersRaw) ? offersRaw : [offersRaw];
  for (const offer of offers) {
    const offerRec = resolveJsonLdNode(offer, idIndex);
    if (!offerRec || visited.has(offerRec)) continue;
    visited.add(offerRec);
    const sellerName = extractNamedEntity(offerRec.seller, idIndex);
    if (sellerName) {
      out.push(sellerName);
    }
    if (offerRec.offers) {
      collectOfferSellers(offerRec.offers, out, idIndex, visited);
    }
    visited.delete(offerRec);
  }
}

/**
 * Extracts retailer name from JSON-LD metadata.
 */
export function extractRetailerFromJsonLd($: CheerioAPI): { name: string | null; candidates: ExtractionCandidate[] } {
  const candidates: ExtractionCandidate[] = [];
  let firstName: string | null = null;

  const pushCandidate = (value: string, method: string, confidence: number) => {
    logger.debug(`Scraper | Identify | Retailer Name match [${method}]: ${value}`, 'Scraper');
    candidates.push({ value, method, confidence });
    if (!firstName) firstName = value;
  };

  const parsedDocs = parseJsonLdScripts($);
  const idIndex = buildJsonLdIdIndex(parsedDocs);

  const findIdentity = (obj: unknown, depth = 0, visited: Set<object> = new Set()) => {
    if (!obj || typeof obj !== 'object' || depth > JSONLD_MAX_DEPTH) return;
    if (Array.isArray(obj)) {
      obj.forEach(item => findIdentity(item, depth + 1, visited));
      return;
    }
    if (visited.has(obj)) return;
    const record = resolveJsonLdNode(obj, idIndex);
    if (!record || visited.has(record) || isIgnoredSchemaNode(record)) return;

    visited.add(obj);
    visited.add(record);
    try {
      const types = normalizeSchemaTypes(record['@type']);
      const isWebSite = types.includes('website');
      const isOrg = types.some(t => ORG_TYPES.has(t));

      let name: string | null = null;
      let method = 'json-ld';

      const publisherName = extractNamedEntity(record.publisher, idIndex);
      const authorName = extractNamedEntity(record.author, idIndex);
      const nodeName = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : null;

      if (publisherName) {
        name = publisherName;
        method = 'json-ld (publisher)';
      } else if (authorName && (isWebSite || isOrg)) {
        name = authorName;
        method = 'json-ld (author)';
      } else if (isWebSite && nodeName) {
        name = nodeName;
        method = 'json-ld (website-name)';
      } else if (isOrg && nodeName) {
        name = nodeName;
        method = 'json-ld (organization-name)';
      }

      if (name) {
        pushCandidate(name, method, 0.95);
      }

      if (record['@graph']) {
        findIdentity(record['@graph'], depth + 1, visited);
      }
    } finally {
      visited.delete(obj);
      visited.delete(record);
    }
  };

  const findSeller = (obj: unknown, depth = 0, visited: Set<object> = new Set()) => {
    if (!obj || typeof obj !== 'object' || depth > JSONLD_MAX_DEPTH) return;
    if (Array.isArray(obj)) {
      obj.forEach(item => findSeller(item, depth + 1, visited));
      return;
    }
    if (visited.has(obj)) return;
    const record = resolveJsonLdNode(obj, idIndex);
    if (!record || visited.has(record) || isIgnoredSchemaNode(record)) return;

    visited.add(obj);
    visited.add(record);
    try {
      if (hasSchemaType(record, ['Product', 'ProductGroup']) && record.offers) {
        const sellers: string[] = [];
        collectOfferSellers(record.offers, sellers, idIndex);
        for (const sellerName of sellers) {
          pushCandidate(sellerName, 'json-ld (seller)', 0.7);
        }
      }

      if (record['@graph']) {
        findSeller(record['@graph'], depth + 1, visited);
      }
    } finally {
      visited.delete(obj);
      visited.delete(record);
    }
  };

  for (const data of parsedDocs) {
    findIdentity(data);
    findSeller(data);
  }

  return { name: firstName, candidates };
}
