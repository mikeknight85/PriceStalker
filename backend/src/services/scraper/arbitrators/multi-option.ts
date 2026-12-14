import { PriceCandidate } from '../../../types/scraper';
import { groupPriceCandidates, pricesMatch, withGroupCurrency } from './utils';
import { PRICE_DRIFT_LOWER, PRICE_DRIFT_UPPER } from '../../../utils/scraping/price/constants';

const MULTI_OPTION_SPREAD_RATIO = 1.05;
const GENERIC_OPTION_MAX_RATIO = 5.0;

function getStandardCandidates(candidates: PriceCandidate[]): PriceCandidate[] {
  return candidates.filter(
    c =>
      c.method !== 'member-price' &&
      c.method !== 'original-price' &&
      Number.isFinite(c.price) &&
      c.price > 0
  );
}

function groupMeanPrice(group: PriceCandidate[]): number {
  return group.reduce((sum, c) => sum + c.price, 0) / group.length;
}

function hasDistinctClustersOverThreshold(pool: PriceCandidate[], maxRatio?: number): boolean {
  if (pool.length < 2) return false;
  const groups = groupPriceCandidates(pool);
  if (groups.length < 2) return false;

  const means = groups.map(groupMeanPrice);
  const min = Math.min(...means);
  const max = Math.max(...means);
  if (min <= 0) return false;

  const ratio = max / min;
  if (ratio <= MULTI_OPTION_SPREAD_RATIO) return false;
  if (maxRatio !== undefined && ratio > maxRatio) return false;

  return true;
}

/**
 * Selects the highest-priority candidate pool that exhibits multiple distinct
 * price options (> 5% spread between distinct clusters).
 *
 * Keeps generic-css noise from triggering false multi-option reviews when
 * higher-priority structured or retailer-configured rules exist, and respects
 * #308 where a single custom-css rule overrides a single stale json-ld value.
 */
function findMultiOptionPool(
  standardCandidates: PriceCandidate[],
  selectedMethod?: string
): PriceCandidate[] | null {
  if (selectedMethod === 'deal-price') {
    const dealPool = standardCandidates.filter(c => c.method === 'deal-price');
    if (hasDistinctClustersOverThreshold(dealPool)) return dealPool;
  }

  if (selectedMethod === 'pre-order-price') {
    const preOrderPool = standardCandidates.filter(c => c.method === 'pre-order-price');
    if (hasDistinctClustersOverThreshold(preOrderPool)) return preOrderPool;
  }

  const customPool = standardCandidates.filter(
    c => c.method === 'custom-css' || c.method === 'custom-regex'
  );
  if (hasDistinctClustersOverThreshold(customPool)) return customPool;

  const jsonLdPool = standardCandidates.filter(c => c.method === 'json-ld');
  if (hasDistinctClustersOverThreshold(jsonLdPool)) return jsonLdPool;

  const hasNonGeneric = standardCandidates.some(c => c.method !== 'generic-css');
  if (!hasNonGeneric) {
    const bySelector = new Map<string, PriceCandidate[]>();
    for (const c of standardCandidates) {
      if (c.method !== 'generic-css') continue;
      const key = c.selector || '';
      const list = bySelector.get(key) || [];
      list.push(c);
      bySelector.set(key, list);
    }

    for (const pool of bySelector.values()) {
      if (hasDistinctClustersOverThreshold(pool, GENERIC_OPTION_MAX_RATIO)) {
        return pool;
      }
    }
  }

  return null;
}

/**
 * Returns true when the scraped standard candidates represent 2+ distinct
 * product options/tiers differing by more than 5%.
 */
export function hasMultiplePriceOptions(
  candidates: PriceCandidate[],
  selectedMethod?: string
): boolean {
  const standardCandidates = getStandardCandidates(candidates);
  return findMultiOptionPool(standardCandidates, selectedMethod) !== null;
}

export interface AnchoredOptionSelection {
  candidate: PriceCandidate;
  sources: Set<string>;
  optionCount: number;
}

/**
 * On multi-option pages with a stored anchor price, selects the option cluster
 * closest to the anchor price within plausible drift bounds using a strict
 * total order comparator.
 */
export function selectAnchoredOptionCandidate(
  candidates: PriceCandidate[],
  anchorPrice: number | null | undefined,
  selectedMethod?: string
): AnchoredOptionSelection | null {
  if (typeof anchorPrice !== 'number' || !Number.isFinite(anchorPrice) || anchorPrice <= 0) {
    return null;
  }

  const standardCandidates = getStandardCandidates(candidates);
  const pool = findMultiOptionPool(standardCandidates, selectedMethod);
  if (!pool) return null;

  const groups = groupPriceCandidates(pool);
  const minPlausible = anchorPrice * PRICE_DRIFT_LOWER;
  const maxPlausible = anchorPrice * PRICE_DRIFT_UPPER;

  const plausibleGroups = groups.filter(group => {
    const avg = groupMeanPrice(group);
    return avg >= minPlausible && avg <= maxPlausible;
  });

  if (plausibleGroups.length === 0) return null;

  plausibleGroups.sort((a, b) => {
    const avgA = groupMeanPrice(a);
    const avgB = groupMeanPrice(b);

    const driftA = Math.abs(avgA - anchorPrice);
    const driftB = Math.abs(avgB - anchorPrice);
    if (driftA !== driftB) {
      return driftA - driftB;
    }

    if (b.length !== a.length) {
      return b.length - a.length;
    }

    return avgA - avgB;
  });

  const winner = withGroupCurrency(plausibleGroups[0]);
  const sources = new Set(
    standardCandidates
      .filter(c => pricesMatch(c.price, winner.price))
      .map(c => `${c.method}:${c.selector || ''}`)
  );

  return {
    candidate: winner,
    sources,
    optionCount: groups.length,
  };
}

const GENERIC_JSONLD_OPTION_LABELS = new Set([
  'Base / starting option',
  'Upgraded / top option',
]);

const DOM_DONOR_METHOD_PRIORITY = [
  'custom-css',
  'deal-price',
  'pre-order-price',
  'generic-css',
] as const;

function isDescriptiveDomLabel(context: string | undefined): boolean {
  if (!context) return false;
  const stripped = context
    .replace(/\b(?:AUD|USD|EUR|GBP|CAD|NZD|CHF|JPY|CNY|INR|SGD|HKD)\b/gi, '')
    .replace(/(?:AU|US|CA|NZ|SG|HK|A|C|S)\$/gi, '')
    .replace(/\bFr\./gi, '')
    .replace(/\b(?:from|now|was|rrp|msrp|price|sale|only|starting|at|inc|incl|excl|gst|vat|tax|each|per|total|approx|save|off|your)\b/gi, '')
    .replace(/[\d\s.,$€£¥₹+\-–—/():]+/g, '');
  return /\p{L}{2,}/u.test(stripped);
}

/**
 * Enriches multi-option JSON-LD candidates that only carry generic fallback
 * labels (or no label) with descriptive DOM option labels extracted at the
 * same exact price. Leaves single-price JSON-LD candidates untouched.
 */
export function enrichJsonLdOptionLabels(candidates: PriceCandidate[]): PriceCandidate[] {
  const jsonLdCandidates = candidates.filter(c => c.method === 'json-ld');
  if (jsonLdCandidates.length === 0) return candidates;

  const distinctJsonLdPrices = new Set(jsonLdCandidates.map(c => c.price));
  const hasGenericLabel = jsonLdCandidates.some(
    c => c.context !== undefined && GENERIC_JSONLD_OPTION_LABELS.has(c.context)
  );
  if (distinctJsonLdPrices.size < 2 && !hasGenericLabel) {
    return candidates;
  }

  const donors: PriceCandidate[] = [];
  for (const method of DOM_DONOR_METHOD_PRIORITY) {
    for (const c of candidates) {
      if (c.method === method && isDescriptiveDomLabel(c.context)) {
        donors.push(c);
      }
    }
  }

  if (donors.length === 0) return candidates;

  for (const c of jsonLdCandidates) {
    if (c.context && !GENERIC_JSONLD_OPTION_LABELS.has(c.context)) continue;
    const match = donors.find(d => Math.abs(d.price - c.price) < 0.01);
    if (match?.context) {
      c.context = match.context;
    }
  }

  return candidates;
}
