export interface ParsedPrice {
  price: number;
  currency: string;
}

export const CURRENCY_MAP: Record<string, string> = {
  '$': 'USD',
  '€': 'EUR',
  '£': 'GBP',
  '¥': 'JPY',
  '₹': 'INR',
  'Fr.': 'CHF',
  'FR.': 'CHF',
  'CHF': 'CHF',
  'CAD': 'CAD',
  'AUD': 'AUD',
  'USD': 'USD',
  'EUR': 'EUR',
  'GBP': 'GBP',
  'NZD': 'NZD',
  'SGD': 'SGD',
  'HKD': 'HKD',
  'JPY': 'JPY',
  'INR': 'INR',
  'CNY': 'CNY',
};

/**
 * A locale to fall back on when a retailer has a configured currency but no
 * usable locale hint, used *only* to tell a thousands separator from a decimal
 * point (issue #293). `retailer_configs.currency_hint` is set by an admin, so
 * it is a reliable signal, and on the JSON-LD path it is frequently the only
 * one available.
 *
 * Every ISO code produced by `CURRENCY_MAP` has an entry, because a partial map
 * would make the fallback silently locale-dependent.
 *
 * The one place this can mislead is a dot-decimal euro market: an Irish price
 * written `1,299` reads as 1.30 under `de-DE`. Comma-decimal usage dominates
 * the euro area by a wide margin and the alternative -- reading a German
 * `1.299` as 1.30 -- is the error #293 was filed for, so the map accepts that
 * trade. A retailer in such a market should carry a locale hint, which wins.
 */
export const CURRENCY_FALLBACK_LOCALE: Record<string, string> = {
  USD: 'en-US',
  GBP: 'en-GB',
  CAD: 'en-CA',
  AUD: 'en-AU',
  NZD: 'en-NZ',
  SGD: 'en-SG',
  HKD: 'en-HK',
  JPY: 'ja-JP',
  CNY: 'zh-CN',
  INR: 'hi-IN',
  EUR: 'de-DE',
  CHF: 'de-CH',
};

// The fractional group is deliberately `\d+` rather than `\d{1,2}`. Capping it
// at two digits makes the group unmatchable when a third decimal follows, so the
// engine backtracks it to empty and `(?!\d)` is then satisfied by the separator
// -- which floors the value ("$1.4599" -> 1, "$1,299.9900" -> 1299). How many
// fraction digits are meaningful is a locale question, and `normalizePrice`
// already owns it; the pattern's job is only to capture the whole number.
export const PRICE_PATTERNS = [
  // AUD $29.99 or USD 29.99 (Prefix currency codes)
  /(AUD|USD|GBP|EUR|CAD|JPY|INR|NZD|SGD|HKD|CHF)\s*([$€£¥₹])?\s*(\d{1,3}(?:[,.\s']?\d{3})*(?:[.,]\d+)?)(?!\d)/i,
  // $29.99 or $29,99 or $ 29.99 or $1'234.56
  /([$€£¥₹])\s*(\d{1,3}(?:[,.\s']?\d{3})*(?:[.,]\d+)?)(?!\d)/,
  // CHF 29.99 or Fr. 29.99 (Swiss franc prefix)
  /(CHF|Fr\.)\s*(\d{1,3}(?:[,.\s']?\d{3})*(?:[.,]\d+)?)(?!\d)/i,
  // 29.99 USD or 29,99 EUR or 29.99 CHF
  /(\d{1,3}(?:[,.\s']?\d{3})*(?:[.,]\d+)?)(?!\d)\s*(USD|EUR|GBP|CAD|AUD|JPY|INR|CHF)/i,
  // Plain number with optional decimal (fallback)
  /(\b\d{1,3}(?:[,.\s']?\d{3})*(?:[.,]\d+)?)(?!\d)/,
];

export const PAYMENT_DENY_LIST = [
  '/mo', 'per month', 'monthly payment', 'a month', 
  'payments starting', 'payment of', 'payments of'
];

/** Lower bound multiplier for plausible price drift relative to anchor price (50% of anchor) */
export const PRICE_DRIFT_LOWER = 0.5;

/** Upper bound multiplier for plausible price drift relative to anchor price (250% of anchor) */
export const PRICE_DRIFT_UPPER = 2.5;
