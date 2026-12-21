import {
  DebugExtractResponse,
  RetailerConfig,
  SelectorDiagnosticCategory,
} from '../../../types/api';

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

export function getEffectiveSelectorList(
  baseline: RetailerConfig | null,
  draft: Partial<RetailerConfig>,
  category: SelectorDiagnosticCategory
): string[] {
  const field = CATEGORY_TO_FIELD[category];
  const draftVal = draft[field];
  if (Array.isArray(draftVal)) return draftVal;
  const baseVal = baseline?.[field];
  return Array.isArray(baseVal) ? baseVal : [];
}

export function computeConfigDiff(
  baseline: RetailerConfig | null,
  draft: Partial<RetailerConfig>
): ConfigDiffSummary {
  const items: ConfigDiffItem[] = [];

  (Object.keys(CATEGORY_TO_FIELD) as SelectorDiagnosticCategory[]).forEach((category) => {
    const field = CATEGORY_TO_FIELD[category];
    const draftArr = draft[field];
    if (!Array.isArray(draftArr)) return;

    const baseArr = Array.isArray(baseline?.[field]) ? baseline[field] : [];
    const baseSet = new Set(baseArr);
    const draftSet = new Set(draftArr);

    const added = draftArr.filter(s => !baseSet.has(s));
    const removed = baseArr.filter(s => !draftSet.has(s));
    const reordered =
      added.length === 0 &&
      removed.length === 0 &&
      (baseArr.length !== draftArr.length || baseArr.some((s, idx) => draftArr[idx] !== s));

    if (added.length > 0 || removed.length > 0 || reordered) {
      items.push({
        category,
        field,
        label: CATEGORY_LABELS[category],
        added,
        removed,
        reordered,
      });
    }
  });

  return {
    hasChanges: items.length > 0,
    items,
  };
}

export function formatFailureReason(
  reason?: DebugExtractResponse['failureReason'],
  detail?: string
): string {
  switch (reason) {
    case 'bot_challenge':
      return detail
        ? `Blocked by bot challenge (${detail}). Try enabling Browser Scraper or Proxy in Fetch Options.`
        : 'Blocked by bot challenge. Try enabling Browser Scraper or Proxy in Fetch Options.';
    case 'page_unavailable':
      return detail
        ? `Product page unavailable (${detail}).`
        : 'Product page returned 404 / unavailable.';
    case 'auto_map_rejected':
      return 'AI auto-mapping could not produce a valid price selector for this page.';
    case 'browser_scraper_failed':
      return detail
        ? `Browser scraper failed: ${detail}`
        : 'Remote browser scraper failed to render this page.';
    case 'no_price_found':
      return 'Page fetched, but no selector extracted a valid price. Inspect the selector audit below.';
    default:
      return 'No price extracted.';
  }
}
