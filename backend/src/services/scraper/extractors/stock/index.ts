import { CheerioAPI } from 'cheerio';
import { StockStatus, ExtractionCandidate } from '../../../../types/scraper';
import { RetailerConfig } from '../../../../models';
import { checkPreOrderPriceSelectors } from './pre-order';
import { checkCustomStockSelectors } from './custom';
import { checkSchemaStock } from './schema';
import { checkGenericStockPhrases } from './generic';
import { settingsCache } from '../../../../utils/cache';
import { evaluateSelector } from '../../core/engine';
import type { StockUnknownReason } from '../../../../types/availability';

export interface StockCandidate extends ExtractionCandidate {
  value: StockStatus;
  method: 'pre-order-price-selector' | 'site-specific' | 'global-selector' | 'schema.org' | 'json-ld' | 'generic-phrases';
}

/**
 * The stock text the page did carry, when none of it could be interpreted.
 *
 * Schema.org values arrive as `unknown` candidates. Text matched by this
 * retailer's own stock selectors does not -- those are deliberately kept out of
 * the candidate list (issue #167) -- so it is looked up here. The global stock
 * selectors are left out: they are loose enough to match a "Check store
 * availability" link, which says nothing about this product's stock.
 */
function findUnrecognisedStockText(
  $: CheerioAPI,
  html: string,
  candidates: StockCandidate[],
  stockSelectors: string[] = []
): string | null {
  const candidate = candidates.find(c => c.value === 'unknown' && c.context);
  if (candidate?.context) return candidate.context;

  for (const selector of stockSelectors) {
    try {
      const text = evaluateSelector($, html, selector).find(r => r.value?.trim())?.value?.trim();
      if (text) return text;
    } catch {
      // Already logged by checkCustomStockSelectors, which ran the same rule.
    }
  }
  return null;
}

/**
 * Extracts stock status from a product page using various heuristics and configurations.
 */
export async function extractStock(
  $: CheerioAPI, 
  domainConfig?: Partial<RetailerConfig>,
  phrases?: { pre: string[], oos: string[], is: string[] },
  extractionSteps: string[] = [],
  globalStockSelectors?: string[],
  html: string = '',
  targetUrl?: string
): Promise<{ status: StockStatus; candidates: StockCandidate[]; unknownReason?: StockUnknownReason }> {
  const candidates: StockCandidate[] = [];

  // 1. Pre-Order Price Selectors (VERY HIGH CONFIDENCE)
  const preOrderPriceCandidates = checkPreOrderPriceSelectors($, domainConfig?.pre_order_price_selectors || []);
  candidates.push(...preOrderPriceCandidates);

  // 2. Custom Stock Selectors (HIGH PRIORITY)
  if (domainConfig?.stock_selectors?.length) {
    const customCandidates = checkCustomStockSelectors($, domainConfig, phrases, false, html);
    candidates.push(...customCandidates);
  }

  // 3. Check schema.org availability and JSON-LD
  const schemaCandidates = checkSchemaStock($, targetUrl);
  candidates.push(...schemaCandidates);

  // 3b. Global System Stock Selectors (New Layer)
  const selectorsToUse = globalStockSelectors || (await settingsCache.getGenericStockSelectors()) || [];
  if (selectorsToUse.length > 0) {
    const globalCandidates = checkCustomStockSelectors($, { stock_selectors: selectorsToUse }, phrases, true, html);
    candidates.push(...globalCandidates);
  }

  // 4. Generic Phrases (Targeted Areas Only)
  if (phrases) {
    const genericCandidate = checkGenericStockPhrases($, phrases, domainConfig);
    if (genericCandidate) {
      candidates.push(genericCandidate);
    }
  }

  // Sort candidates by confidence descending
  candidates.sort((a, b) => b.confidence - a.confidence);

  // Determine final winning status based on highest confidence candidate that is not 'unknown'
  let finalStatus: StockStatus = 'unknown';
  let unknownReason: StockUnknownReason | undefined;
  const winner = candidates.find(c => c.value !== 'unknown');
  if (winner) {
    finalStatus = winner.value;
    extractionSteps.push(`Extract | Stock | Match: ${finalStatus} (via ${winner.method}${winner.selector ? `: ${winner.selector}` : ''})`);
  } else {
    extractionSteps.push(`Extract | Stock | Match: Unknown`);
    const unrecognised = findUnrecognisedStockText($, html, candidates, domainConfig?.stock_selectors ?? []);
    if (unrecognised) {
      extractionSteps.push(`Extract | Stock | Unrecognised value: "${unrecognised.slice(0, 80)}"`);
    }
    unknownReason = unrecognised ? 'stock_unrecognised' : 'stock_not_found';
  }

  return { status: finalStatus, candidates, unknownReason };
}

export * from './pre-order';
export * from './custom';
export * from './schema';
export * from './generic';

