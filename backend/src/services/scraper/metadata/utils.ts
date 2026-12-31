import { type CheerioAPI } from 'cheerio';
import { ExtractionCandidate } from '../../../types/scraper';
import { parseSelector } from '../extractors/metadata';
import { evaluateSelector } from '../core/engine';
import {
  IGNORED_SCHEMA_KEYS,
  JSONLD_MAX_DEPTH,
  buildJsonLdIdIndex,
  hasSchemaType,
  isIgnoredSchemaNode,
  parseJsonLdScripts,
  resolveJsonLdNode,
} from '../extractors/jsonld-utils';

/**
 * Extracts metadata using a list of selectors and a method label.
 */
export function extractMetaWithCandidates(
  $: CheerioAPI,
  selectors?: string[],
  methodLabel: string = 'site-specific',
  html?: string
) {
  const candidates: ExtractionCandidate[] = [];
  if (!selectors) return { value: null, candidates };
  
  for (const s of selectors) {
    try {
      const results = evaluateSelector($, html || '', s);
      for (const res of results) {
        if (res.value) {
          candidates.push({ value: res.value, method: methodLabel, selector: s, confidence: 1.0 });
        }
      }
    } catch (e) {}
  }
  return { value: candidates[0]?.value || null, candidates };
}

/**
 * Recursively searches JSON-LD object for a specific key and type.
 */
export function findInJsonLd(
  $: CheerioAPI,
  type: string | ReadonlyArray<string>,
  extractor: (obj: Record<string, unknown>, idIndex: ReadonlyMap<string, Record<string, unknown>>) => void
) {
  const parsedDocs = parseJsonLdScripts($);
  const idIndex = buildJsonLdIdIndex(parsedDocs);
  const visitedObjects = new WeakSet<object>();

  const walk = (obj: unknown, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > JSONLD_MAX_DEPTH) return;
    if (Array.isArray(obj)) {
      obj.forEach(item => walk(item, depth + 1));
      return;
    }
    if (visitedObjects.has(obj)) return;
    const record = resolveJsonLdNode(obj, idIndex);
    if (!record || visitedObjects.has(record) || isIgnoredSchemaNode(record)) return;

    visitedObjects.add(obj);
    visitedObjects.add(record);

    if (hasSchemaType(record, type)) {
      extractor(record, idIndex);
    }

    if (record['@graph']) {
      if (Array.isArray(record['@graph'])) {
        record['@graph'].forEach(item => walk(item, depth + 1));
      } else {
        walk(record['@graph'], depth + 1);
      }
    } else {
      for (const [key, val] of Object.entries(record)) {
        if (!IGNORED_SCHEMA_KEYS.has(key)) {
          walk(val, depth + 1);
        }
      }
    }
  };

  for (const data of parsedDocs) {
    walk(data);
  }
}

export function evaluateMetadataSelectors(
  $: CheerioAPI,
  siteSelectors: string[],
  genericSelectors: string[],
  extractionSteps: string[],
  fieldName: string,
  html?: string
): any[] {
  let candidates: any[] = [];
  
  if (siteSelectors.length > 0) {
    const cleanSiteSelectors = Array.from(new Set(siteSelectors.map(s => s.trim()).filter(Boolean)));
    extractionSteps.push(`Extract | ${fieldName} | Evaluating site-specific selectors: ${JSON.stringify(cleanSiteSelectors)}`);
    const siteRes = extractMetaWithCandidates($, cleanSiteSelectors, 'site-specific', html);
    if (siteRes.candidates && siteRes.candidates.length > 0) {
      candidates.push(...siteRes.candidates);
    }
  }
  
  if (candidates.length === 0 && genericSelectors.length > 0) {
    const cleanGenericSelectors = Array.from(new Set(genericSelectors.map(s => s.trim()).filter(Boolean)));
    extractionSteps.push(`Extract | ${fieldName} | Evaluating generic selectors: ${JSON.stringify(cleanGenericSelectors)}`);
    const genericRes = extractMetaWithCandidates($, cleanGenericSelectors, 'generic', html);
    if (genericRes.candidates && genericRes.candidates.length > 0) {
      for (const c of genericRes.candidates) {
        c.confidence = 0.6;
      }
      candidates.push(...genericRes.candidates);
    }
  }
  
  return candidates;
}
