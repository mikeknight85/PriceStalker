import { load, type CheerioAPI } from 'cheerio';
import { DOMParser } from '@xmldom/xmldom';
import * as xpath from 'xpath';
import { parseSelector, ParsedSelector } from './selectors';
import { extractByRegex } from '../extractors/price-extraction';
import { isFormerPrice } from '../extractors/former-price';
import { readCurrentPriceText, readPriceText } from '../extractors/price-text';

export interface EvaluationResult {
  value: string | null;
  status?: string | null;
  domContext?: string;
}

const CONTEXT_ATTRS = ['aria-label', 'data-variant', 'data-option', 'data-tier', 'data-label', 'title'] as const;
const CONTEXT_LABEL_SELECTOR =
  'h1, h2, h3, h4, h5, h6, legend, label, [class*="title" i], [class*="name" i], [class*="label" i], [class*="variant" i], [class*="option" i], [class*="storage" i], [class*="capacity" i], [class*="size" i], strong, b, dt, th';
const STOP_TAGS = new Set(['body', 'html', 'main']);

function cleanDomContextText(raw: string | undefined, matchedVal: string): string | undefined {
  if (!raw) return undefined;
  const normalized = raw
    .replace(/\s+/g, ' ')
    .replace(/^[\s:|\-–—•]+|[\s:|\-–—•]+$/g, '')
    .trim();
  if (!normalized) return undefined;
  const normalizedVal = matchedVal.replace(/\s+/g, ' ').trim();
  if (normalized.toLowerCase() === normalizedVal.toLowerCase()) return undefined;
  return normalized.length > 80 ? normalized.substring(0, 80).trimEnd() : normalized;
}

function extractElementDomContext(
  $: CheerioAPI,
  $el: ReturnType<CheerioAPI>,
  matched: ReturnType<CheerioAPI>,
  matchedSelector: string,
  val: string
): string | undefined {

  for (const attr of CONTEXT_ATTRS) {
    const cleaned = cleanDomContextText($el.attr(attr), val);
    if (cleaned) return cleaned;
  }

  // Walk up to 3 ancestor levels, stopping before body/html/main or any container
  // that wraps more than one matched price element.
  let container: ReturnType<CheerioAPI> | null = null;
  let current = $el.parent();
  for (let depth = 0; depth < 3 && current.length > 0; depth++) {
    const containerNode = current[0];
    const tagName =
      containerNode && 'tagName' in containerNode && typeof containerNode.tagName === 'string'
        ? containerNode.tagName.toLowerCase()
        : '';
    if (STOP_TAGS.has(tagName)) break;

    const matchCount = matched.filter((_, m) => m === containerNode || $.contains(containerNode, m)).length;
    if (matchCount > 1) break;

    container = current;
    current = current.parent();
  }

  if (!container) return undefined;

  // 1. Check explicit attributes on the container or intermediate ancestors
  let cursor = $el.parent();
  while (cursor.length > 0) {
    for (const attr of CONTEXT_ATTRS) {
      const cleaned = cleanDomContextText(cursor.attr(attr), val);
      if (cleaned) return cleaned;
    }
    if (cursor[0] === container[0]) break;
    cursor = cursor.parent();
  }

  // 2. Search inside the container for heading/label/variant elements
  const labelNodes = container.find(CONTEXT_LABEL_SELECTOR);
  for (let i = 0; i < labelNodes.length; i++) {
    const $label = $(labelNodes[i]).clone();
    $label.find('script, style, noscript').remove();
    $label.find(matchedSelector).remove();
    const cleaned = cleanDomContextText($label.text(), val);
    if (cleaned) return cleaned;
  }

  // 3. Fallback: remaining container text with matched price elements removed
  const cloned = container.clone();
  cloned.find('script, style, noscript').remove();
  cloned.find(matchedSelector).remove();
  const fallback = cleanDomContextText(cloned.text(), val);
  if (fallback && /[a-zA-Z0-9]/.test(fallback)) {
    return fallback;
  }

  return undefined;
}

/**
 * Serialised form of the denoised DOM, cached per Cheerio instance.
 *
 * Regex selectors are evaluated one at a time, and $.html() walks the whole
 * document, so serialising on every evaluation would repeat that work for each
 * rule. The cache is a WeakMap so it disappears with the document.
 */
const denoisedHtmlCache = new WeakMap<object, string>();

function denoisedHtmlFor($: CheerioAPI, fallback: string): string {
  try {
    const cached = denoisedHtmlCache.get($ as unknown as object);
    if (cached !== undefined) return cached;

    const serialised = $.html();
    denoisedHtmlCache.set($ as unknown as object, serialised);
    return serialised;
  } catch {
    // A malformed document should degrade to the old behaviour rather than
    // losing the selector entirely.
    return fallback;
  }
}

export interface EvaluateOptions {
  /** The values are prices: read the text so that the decimal point survives. */
  asPrice?: boolean;
  /** With `asPrice`: leave out former prices, as marked in the page, and bare discounts. CSS selectors only. */
  skipFormer?: boolean;
}

/** `readPriceText` for an XPath result, which is not a Cheerio node. */
function readXpathPriceText(node: { nodeType?: number; toString(): string }): string | null {
  const ELEMENT_NODE = 1;
  if (node.nodeType !== ELEMENT_NODE) return null;
  const $node = load(node.toString(), { xml: true }, false);
  const root = $node.root().children().get(0);
  return root ? readPriceText($node, root) : null;
}

/**
 * Evaluates a selector against a DOM ($) or raw HTML.
 */
export function evaluateSelector(
  $: CheerioAPI,
  html: string,
  selector: string | ParsedSelector,
  options: EvaluateOptions = {}
): EvaluationResult[] {
  const parsed = typeof selector === 'string' ? parseSelector(selector) : selector;
  const results: EvaluationResult[] = [];

  if (parsed.engine === 'regex') {
    // Match against the denoised document, not the raw response. The raw HTML
    // still contains the sidebars, carousels, footers and tracking payloads the
    // denoiser removed, so a regex written for the product area was matching
    // prices from unrelated parts of the page.
    const matches = extractByRegex(denoisedHtmlFor($, html), [parsed.realSelector]);
    for (const val of matches) {
      const modified = applyModifier({ value: val }, parsed);
      if (modified) {
        results.push(modified);
      }
    }
    return results;
  }

  if (parsed.engine === 'xpath') {
    try {
      // Use Cheerio's XML output to get a more well-formed structure for xmldom
      const wellFormedHtml = $.xml();
      const doc = new DOMParser().parseFromString(wellFormedHtml, 'text/xml');
      const nodes = xpath.select(parsed.realSelector, doc as any);
      
      if (Array.isArray(nodes)) {
        for (const node of nodes) {
          let val: string | null = null;
          if (parsed.method === 'attr' && parsed.attribute) {
            val = (node as any).getAttribute?.(parsed.attribute) || null;
          } else if (parsed.method === 'html') {
            val = node.toString();
          } else {
            val = node.textContent || null;
          }

          if (val !== null) {
            const modified = applyModifier({ value: val.trim() }, parsed);
            if (modified) {
              if (options.asPrice && parsed.method === 'text') {
                modified.value = readXpathPriceText(node as unknown as Node) ?? modified.value;
              }
              results.push(modified);
            }
          }
        }
      }
    } catch (e) {
      // SILENT FAIL for now
    }
    return results;
  }

  // Default: CSS (Cheerio)
  const matched = $(parsed.realSelector);
  const hasMultipleMatches = matched.length > 1 && matched.length <= 60;
  matched.each((_, el) => {
    if (options.skipFormer && isFormerPrice($, el)) return;
    let val: string | null = null;
    if (parsed.method === 'attr' && parsed.attribute) {
      val = $(el).attr(parsed.attribute) || null;
    } else if (parsed.method === 'html') {
      val = $(el).html();
    } else {
      const cloned = $(el).clone();
      cloned.find('script, style, noscript').remove();
      val = cloned.text().trim();
    }

    if (val !== null) {
      const modified = applyModifier({ value: val }, parsed);
      if (modified) {
        if (hasMultipleMatches) {
          const domContext = extractElementDomContext($, $(el), matched, parsed.realSelector, val);
          if (domContext) {
            modified.domContext = domContext;
          }
        }
        // Last, so modifiers and labels still compare the text as the page has it.
        if (options.asPrice && parsed.method === 'text') {
          modified.value = options.skipFormer ? readCurrentPriceText($, el) : readPriceText($, el);
        }
        results.push(modified);
      }
    }
  });

  return results;
}

/**
 * Applies a modifier to an evaluation result.
 * If a modifier is present but doesn't match, it returns NULL (to indicate exclusion).
 */
function applyModifier(result: EvaluationResult, parsed: ParsedSelector): EvaluationResult | null {
  if (!parsed.modifier || !result.value) return result;

  const { type, value, targetStatus } = parsed.modifier;
  const currentVal = result.value.toLowerCase();
  const targetVal = value.toLowerCase();

  let match = false;
  if (type === 'equals') {
    match = currentVal === targetVal;
  } else if (type === 'contains') {
    match = currentVal.includes(targetVal);
  }

  if (match) {
    return { ...result, status: targetStatus };
  }

  return null; // Exclusion: Modifier present but did not match
}
