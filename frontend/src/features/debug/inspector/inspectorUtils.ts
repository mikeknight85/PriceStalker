import {
  InspectResponse,
  RetailerConfig,
  SelectorDiagnosticCategory,
} from '../../../types/api';
import { describeUnavailableReason } from '../../../utils/availability';

export type SelectorConfigField =
  | 'price_selectors'
  | 'deal_price_selectors'
  | 'member_price_selectors'
  | 'original_price_selectors'
  | 'pre_order_price_selectors'
  | 'name_selectors'
  | 'retailer_name_selectors'
  | 'image_selectors'
  | 'stock_selectors'
  | 'exclusion_selectors';

/** Edited selector lists that are not saved yet. */
export type SelectorDraft = Partial<Record<SelectorConfigField, string[]>>;

export const CATEGORY_TO_FIELD: Record<SelectorDiagnosticCategory, SelectorConfigField> = {
  price: 'price_selectors',
  'deal-price': 'deal_price_selectors',
  'member-price': 'member_price_selectors',
  'original-price': 'original_price_selectors',
  'pre-order-price': 'pre_order_price_selectors',
  name: 'name_selectors',
  retailer: 'retailer_name_selectors',
  image: 'image_selectors',
  stock: 'stock_selectors',
  exclusion: 'exclusion_selectors',
};

export const CATEGORY_LABELS: Record<SelectorDiagnosticCategory, string> = {
  price: 'Standard Price',
  'deal-price': 'Deal Price',
  'member-price': 'Member Price',
  'original-price': 'Original / RRP',
  'pre-order-price': 'Pre-Order Price',
  name: 'Product Name',
  retailer: 'Retailer Name',
  image: 'Product Image',
  stock: 'Stock Status',
  exclusion: 'Exclusion',
};

export const CATEGORIES = Object.keys(CATEGORY_TO_FIELD) as SelectorDiagnosticCategory[];

export interface ConfigDiffItem {
  category: SelectorDiagnosticCategory;
  field: SelectorConfigField;
  label: string;
  added: string[];
  removed: string[];
  reordered: boolean;
}

export interface ConfigDiffSummary {
  hasChanges: boolean;
  items: ConfigDiffItem[];
}

function storedList(baseline: RetailerConfig | null, field: SelectorConfigField): string[] {
  const list = baseline?.[field];
  return Array.isArray(list) ? list : [];
}

export function getEffectiveSelectorList(
  baseline: RetailerConfig | null,
  draft: SelectorDraft,
  category: SelectorDiagnosticCategory
): string[] {
  const field = CATEGORY_TO_FIELD[category];
  return draft[field] ?? storedList(baseline, field);
}

export function computeConfigDiff(baseline: RetailerConfig | null, draft: SelectorDraft): ConfigDiffSummary {
  const items: ConfigDiffItem[] = [];

  for (const category of CATEGORIES) {
    const field = CATEGORY_TO_FIELD[category];
    const draftArr = draft[field];
    if (!draftArr) continue;

    const baseArr = storedList(baseline, field);
    const added = draftArr.filter(s => !baseArr.includes(s));
    const removed = baseArr.filter(s => !draftArr.includes(s));
    const reordered =
      added.length === 0 &&
      removed.length === 0 &&
      (baseArr.length !== draftArr.length || baseArr.some((s, idx) => draftArr[idx] !== s));

    if (added.length > 0 || removed.length > 0 || reordered) {
      items.push({ category, field, label: CATEGORY_LABELS[category], added, removed, reordered });
    }
  }

  return { hasChanges: items.length > 0, items };
}

/** Drops lists that were edited back to what is stored, so that they are not saved. */
export function changedLists(baseline: RetailerConfig | null, draft: SelectorDraft): SelectorDraft {
  return Object.fromEntries(computeConfigDiff(baseline, draft).items.map(({ field }) => [field, draft[field]]));
}

/** What to save: each changed list, with what it looked like when it was edited. */
export function toSelectorChanges(
  baseline: RetailerConfig | null,
  draft: SelectorDraft
): Record<string, { from: string[]; to: string[] }> {
  return Object.fromEntries(
    Object.entries(changedLists(baseline, draft)).map(([field, to]) =>
      [field, { from: storedList(baseline, field as SelectorConfigField), to }])
  );
}

/**
 * Moves unsaved edits onto a config that changed in the meantime. Selectors that
 * were added there are kept, ones that were removed there stay removed.
 */
export function rebaseDraft(old: RetailerConfig | null, draft: SelectorDraft, fresh: RetailerConfig | null): SelectorDraft {
  const next: SelectorDraft = {};
  for (const { field, added } of computeConfigDiff(old, draft).items) {
    const mine = draft[field] ?? [];
    const before = storedList(old, field);
    const now = storedList(fresh, field);
    next[field] = [
      ...mine.filter(s => added.includes(s) || now.includes(s)),
      ...now.filter(s => !before.includes(s) && !mine.includes(s)),
    ];
  }
  return changedLists(fresh, next);
}

/** Why there is no price, and what to try. */
export function describeMissingPrice(
  result: Pick<InspectResponse, 'failureReason' | 'failureDetail' | 'unavailableReason' | 'stockStatus'>
): string {
  const detail = result.failureDetail ? ` (${result.failureDetail})` : '';
  switch (result.failureReason) {
    case 'bot_challenge':
      return `The shop answered with a bot check${detail}. Try another scrape engine or a proxy under Fetch Options.`;
    case 'page_unavailable':
      return result.failureDetail
        ? `The product page is not available${detail}.`
        : `${describeUnavailableReason(result.unavailableReason) ?? 'The product page is not available'}.`;
    case 'auto_map_rejected':
      return 'AI auto-mapping could not produce a valid price selector for this page.';
    case 'browser_scraper_failed':
      return `The Browser Scraper could not read this page${detail}.`;
    case 'site_maintenance':
    case 'browser_scraper_disabled':
    case 'variant_not_found':
    case 'variant_choice_needed':
      return `${describeUnavailableReason(result.failureReason)}.`;
    case 'no_variants_found':
      return `${describeUnavailableReason('variant_extraction_failed')}.`;
    case 'no_price_found':
      return 'The page was read, but no selector found a valid price. The table below shows why.';
    default:
      if (result.unavailableReason) return `${describeUnavailableReason(result.unavailableReason)}.`;
      return ['out_of_stock', 'pre_order', 'not_available'].includes(result.stockStatus)
        ? 'No price, which is normal for this stock status.'
        : 'No price was found.';
  }
}
