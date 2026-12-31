import type { SelectorDiagnosticCategory } from './scraper';

/** The `retailer_configs` selector lists the Scrape Inspector reads, tries out and saves. */
export const SELECTOR_FIELD_BY_CATEGORY = {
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
} as const satisfies Record<SelectorDiagnosticCategory, string>;

export type SelectorField = (typeof SELECTOR_FIELD_BY_CATEGORY)[SelectorDiagnosticCategory];
export type SelectorLists = Partial<Record<SelectorField, string[]>>;

export const SELECTOR_FIELDS = Object.values(SELECTOR_FIELD_BY_CATEGORY) as SelectorField[];

export const MAX_SELECTOR_LENGTH = 2000;
const MAX_SELECTORS_PER_FIELD = 200;

export function badRequest(message: string): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode: 400 });
}

/** Checks one selector list from a request. Trims it and drops blanks and repeats. */
export function readSelectorList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some(s => typeof s !== 'string')) {
    throw badRequest(`${field} must be a list of selectors.`);
  }
  if (value.length > MAX_SELECTORS_PER_FIELD) {
    throw badRequest(`${field} has more than ${MAX_SELECTORS_PER_FIELD} selectors.`);
  }
  if (value.some((s: string) => s.length > MAX_SELECTOR_LENGTH)) {
    throw badRequest(`A selector in ${field} is longer than ${MAX_SELECTOR_LENGTH} characters.`);
  }
  return [...new Set((value as string[]).map(s => s.trim()))].filter(Boolean);
}

/** Reads a draft of selector lists from a request. Anything that is not one is refused. */
export function readSelectorLists(value: unknown): SelectorLists {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw badRequest('The draft must be an object of selector lists.');
  const lists: SelectorLists = {};
  for (const [key, list] of Object.entries(value)) {
    const field = SELECTOR_FIELDS.find(f => f === key);
    if (!field) throw badRequest(`"${key.slice(0, 60)}" is not a selector list.`);
    lists[field] = readSelectorList(list, field);
  }
  return lists;
}
