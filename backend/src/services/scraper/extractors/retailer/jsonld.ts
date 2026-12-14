import { CheerioAPI } from 'cheerio';
import { ExtractionCandidate } from '../../../../types/scraper';
import { logger } from '../../../../utils/system/logger';
import {
  JSONLD_MAX_DEPTH,
  hasSchemaType,
  isIgnoredSchemaNode,
  normalizeSchemaTypes,
  parseJsonLdScripts,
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

function extractNamedEntity(val: unknown): string | null {
  if (!val) return null;
  if (typeof val === 'string') return val.trim() || null;
  if (typeof val === 'object' && !Array.isArray(val)) {
    const name = (val as Record<string, unknown>).name;
    if (typeof name === 'string' && name.trim()) return name.trim();
  }
  return null;
}

function collectOfferSellers(offersRaw: unknown, out: string[]): void {
  const offers = Array.isArray(offersRaw) ? offersRaw : [offersRaw];
  for (const offer of offers) {
    if (!offer || typeof offer !== 'object' || Array.isArray(offer)) continue;
    const offerRec = offer as Record<string, unknown>;
    const sellerName = extractNamedEntity(offerRec.seller);
    if (sellerName) {
      out.push(sellerName);
    }
    if (offerRec.offers) {
      collectOfferSellers(offerRec.offers, out);
    }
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

  const findIdentity = (obj: unknown, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > JSONLD_MAX_DEPTH) return;
    if (Array.isArray(obj)) {
      obj.forEach(item => findIdentity(item, depth + 1));
      return;
    }
    if (isIgnoredSchemaNode(obj)) return;

    const record = obj as Record<string, unknown>;
    const types = normalizeSchemaTypes(record['@type']);
    const isWebSite = types.includes('website');
    const isOrg = types.some(t => ORG_TYPES.has(t));

    let name: string | null = null;
    let method = 'json-ld';

    const publisherName = extractNamedEntity(record.publisher);
    const authorName = extractNamedEntity(record.author);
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
      findIdentity(record['@graph'], depth + 1);
    }
  };

  const findSeller = (obj: unknown, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > JSONLD_MAX_DEPTH) return;
    if (Array.isArray(obj)) {
      obj.forEach(item => findSeller(item, depth + 1));
      return;
    }
    if (isIgnoredSchemaNode(obj)) return;

    const record = obj as Record<string, unknown>;
    if (hasSchemaType(record, ['Product', 'ProductGroup']) && record.offers) {
      const sellers: string[] = [];
      collectOfferSellers(record.offers, sellers);
      for (const sellerName of sellers) {
        pushCandidate(sellerName, 'json-ld (seller)', 0.7);
      }
    }

    if (record['@graph']) {
      findSeller(record['@graph'], depth + 1);
    }
  };

  for (const data of parseJsonLdScripts($)) {
    findIdentity(data);
    findSeller(data);
  }

  return { name: firstName, candidates };
}
