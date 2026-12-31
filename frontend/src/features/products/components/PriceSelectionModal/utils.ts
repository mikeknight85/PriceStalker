import { formatPrice } from '../../../../utils/format';
import type { PriceReviewResponse } from '../../../../types/api';
import type { VariantSelectionValue } from '../VariantSelector/utils';

/** The option a price belongs to. Sent back when it is picked, so that it is what gets tracked. */
export interface CandidateVariant extends VariantSelectionValue {
  stock_status?: string | null;
}

/**
 * The stock to save with the picked price: the option's own, or else the page's.
 * A status the browser scraper read belongs to the page as a whole, so it is not
 * passed on to one option of it (issue #391).
 */
export function reviewedStock(
  review: Pick<PriceReviewResponse, 'stockStatus' | 'stockFromBrowser'>,
  variant?: CandidateVariant
): { stockStatus: string; stockFromBrowser?: boolean } {
  if (variant?.stock_status) return { stockStatus: variant.stock_status, stockFromBrowser: false };
  if (variant && review.stockFromBrowser) return { stockStatus: 'unknown', stockFromBrowser: false };
  return { stockStatus: review.stockStatus, stockFromBrowser: review.stockFromBrowser };
}

export interface ModalPriceCandidate {
  price: number;
  currency: string;
  method: string;
  context?: string;
  confidence: number;
  selector?: string;
  variant?: CandidateVariant;
}

export const METHOD_TIERS: Record<string, number> = {
  'deal-price': 1,
  'member-price': 1,
  'pre-order-price': 1,
  'original-price': 1,
  'custom-css': 2,
  'custom-regex': 2,
  'json-ld': 3,
  'variant': 3,
  'schema-microdata': 3,
  'ai': 4,
  'standard-css': 4,
  'generic-css': 5,
};

const METHOD_DESCRIPTIONS: Record<string, string> = {
  'json-ld': 'Found in JSON-LD page metadata (schema.org)',
  'schema-microdata': 'Found in HTML microdata attributes (schema.org)',
  'custom-css': 'Matched configured retailer selector',
  'custom-regex': 'Matched configured pattern rule',
  'standard-css': 'Found using standard CSS selectors',
  'site-specific': 'Extracted using site-specific rules',
  'generic-css': 'Found using general price selectors',
  'ai': 'Detected by AI analysis',
  'member-price': 'Price available to members/subscribers',
  'deal-price': 'Promotional or limited-time deal',
  'original-price': 'Original list price or MSRP / RRP',
  'pre-order-price': 'Price for item currently in pre-order',
};

export const REVIEW_REASON_COPY: Record<string, string> = {
  no_consensus: 'Our scrapers found multiple conflicting prices. Please confirm the correct price.',
  missing_currency: 'We found a price but could not determine its currency. Please confirm the price and select its currency.',
  ai_correction: 'Our AI suggested a different price from the raw layout. Please review and confirm.',
  oos_guardrail: 'This item appears to be out of stock. Please confirm the last known price.',
  manual_rescan: 'You requested a manual re-scan. Please verify the current price.',
  first_scan: 'This is the first scan for this product. Please select the correct price to track.',
  multiple_options: 'This page offers multiple product tiers or configurations. Select which one you want to track:',
};

export function getCandidateContextText(candidate: ModalPriceCandidate, locale?: string | null): string {
  const raw = candidate.context?.trim();
  if (raw) {
    const currencyCode = candidate.currency?.trim();
    const escapedCode = currencyCode ? currencyCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
    const currencyToken = escapedCode
      ? `(?:${escapedCode}|AU\\$|US\\$|CA\\$|NZ\\$|HK\\$|SG\\$|R\\$|CHF|kr|[$€£¥₹])`
      : `(?:AU\\$|US\\$|CA\\$|NZ\\$|HK\\$|SG\\$|R\\$|CHF|kr|[$€£¥₹])`;
    const priceOnlyPattern = new RegExp(`^(?:${currencyToken}\\s*)*[\\d,.\\s]+(?:\\s*${currencyToken})?$`);
    if (priceOnlyPattern.test(raw)) {
      const normalized = raw.replace(/[^0-9.,]/g, '');
      const formattedDigits = formatPrice(candidate.price, candidate.currency, locale).replace(/[^0-9.,]/g, '');
      if (normalized.length > 0 && (normalized === formattedDigits || parseFloat(normalized.replace(/,/g, '')) === candidate.price)) {
        return METHOD_DESCRIPTIONS[candidate.method] || 'No additional context';
      }
    }
    return raw;
  }
  return METHOD_DESCRIPTIONS[candidate.method] || 'No additional context';
}

export function getModalTitle(reviewReason: string | undefined, uniqueCandidateCount: number): string {
  if (reviewReason === 'multiple_options') return 'Select Product Option';
  return uniqueCandidateCount > 1 ? 'Multiple Prices Found' : 'Confirm Price';
}

function isRegexSelector(c: ModalPriceCandidate): boolean {
  if (c.method === 'custom-regex') return true;
  const sel = c.selector || '';
  return sel.startsWith('regex:') || (sel.startsWith('~') && sel.endsWith('~'));
}

export function prepareModalCandidates<T extends ModalPriceCandidate>(
  candidates: T[],
  reviewReason?: string
): T[] {
  const isMultiOption = reviewReason === 'multiple_options';
  const sorted = [...candidates].sort((a, b) => {
    const tierA = METHOD_TIERS[a.method] ?? 99;
    const tierB = METHOD_TIERS[b.method] ?? 99;

    if (isMultiOption) {
      if (Boolean(a.variant) !== Boolean(b.variant)) return a.variant ? -1 : 1;
      const regexA = isRegexSelector(a);
      const regexB = isRegexSelector(b);
      if (regexA !== regexB) return regexA ? 1 : -1;
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      if (tierA !== tierB) return tierA - tierB;
      return a.price - b.price;
    }

    if (tierA !== tierB) return tierA - tierB;
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return a.price - b.price;
  });

  const result: T[] = [];
  const seen = new Map<string, number>();

  for (const c of sorted) {
    const tier = METHOD_TIERS[c.method] ?? 99;
    // Two options at the same price are still two options.
    const option = c.variant ? c.variant.variant_id ?? c.variant.variant_options?.join('/') ?? c.variant.variant_label : '';
    const key = `${c.price.toFixed(2)}_${tier}_${option}`;
    const existingIdx = seen.get(key);

    if (existingIdx === undefined) {
      seen.set(key, result.length);
      result.push({ ...c });
    } else if (!result[existingIdx].context && c.context) {
      result[existingIdx] = { ...result[existingIdx], context: c.context };
    }
  }

  return result;
}
