import { PriceCandidate } from '../../../types/scraper';
import { ExtractedVariant, normalizeVariantToken } from '../../../types/variants';
import { groupPriceCandidates } from './utils';

const MULTI_OPTION_SPREAD_RATIO = 1.05;
const GENERIC_OPTION_MAX_RATIO = 5.0;

function getStandardCandidates(candidates: PriceCandidate[]): PriceCandidate[] {
  return candidates.filter(
    c =>
      c.method !== 'member-price' &&
      c.method !== 'original-price' &&
      // A price API (issue #352) says nothing about the options of the page.
      c.method !== 'price-source' &&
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

const PAGE_OPTION_METHODS: ReadonlySet<string> = new Set(['custom-css', 'generic-css', 'deal-price', 'pre-order-price']);

/** Prefix of the ids given to options read from the page's own labels. */
export const PAGE_OPTION_ID_PREFIX = 'option:';

/**
 * Options a page shows only as labelled prices ("256GB  A$1,049"), with no
 * structured data behind them. The label is the only identity they have, so a
 * price whose label is missing, meaningless or shared by another price is left
 * out: it could not be found again.
 */
export function extractPageOptions(candidates: PriceCandidate[]): ExtractedVariant[] {
  const byLabel = new Map<string, ExtractedVariant | null>();
  for (const c of getStandardCandidates(candidates)) {
    if (!PAGE_OPTION_METHODS.has(c.method) || !c.context || !isDescriptiveDomLabel(c.context)) continue;
    const token = normalizeVariantToken(c.context);
    if (!token) continue;
    const existing = byLabel.get(token);
    if (existing === undefined) {
      byLabel.set(token, {
        id: `${PAGE_OPTION_ID_PREFIX}${token}`,
        label: c.context,
        options: [],
        stockStatus: 'unknown',
        inStock: false,
        price: c.price,
        currency: c.currency || null,
        usesPageStock: true,
      });
    } else if (existing && Math.abs((existing.price ?? 0) - c.price) >= 0.01) {
      byLabel.set(token, null);
    }
  }
  return [...byLabel.values()].filter((v): v is ExtractedVariant => v !== null);
}

/** The labelled options among the prices that `hasMultiplePriceOptions` asks about. */
export function extractOpenPageOptions(candidates: PriceCandidate[], selectedMethod?: string): ExtractedVariant[] {
  return extractPageOptions(findMultiOptionPool(getStandardCandidates(candidates), selectedMethod) ?? []);
}

/** True when the variants are sold at prices more than 5% apart. */
export function haveDistinctPrices(variants: ExtractedVariant[]): boolean {
  const prices = variants
    .map(v => v.price)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p) && p > 0);
  return prices.length > 1 && Math.max(...prices) / Math.min(...prices) > MULTI_OPTION_SPREAD_RATIO;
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
 * Gives the ends of a bare price range ("Base / starting option") the name the
 * page itself shows at that exact price, such as "512GB Storage".
 */
export function nameRangeOptions(options: ExtractedVariant[], candidates: PriceCandidate[]): ExtractedVariant[] {
  if (!options.some(o => GENERIC_JSONLD_OPTION_LABELS.has(o.label))) return options;

  const donors = DOM_DONOR_METHOD_PRIORITY.flatMap(method =>
    candidates.filter(c => c.method === method && isDescriptiveDomLabel(c.context))
  );
  return options.map(option => {
    if (!GENERIC_JSONLD_OPTION_LABELS.has(option.label)) return option;
    const donor = donors.find(d => Math.abs(d.price - (option.price ?? 0)) < 0.01);
    return donor?.context ? { ...option, label: donor.context } : option;
  });
}
