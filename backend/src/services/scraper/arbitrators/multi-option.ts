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
