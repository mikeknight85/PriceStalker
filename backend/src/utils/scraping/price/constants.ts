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

// The grouped integer part of a price, as one source of truth. It used to be
// written out five times below, so a fix had to be applied five times and a
// miss was invisible.
//
// Two alternatives, Indian first because it is the longer match where it
// applies and the regex engine takes the first alternative that lets the whole
// pattern succeed:
//
//   1. The Indian system groups the last three digits and then in twos --
//      1,29,999 (a lakh and change), 12,34,567, 1,00,00,000. The western
//      alternative cannot describe that: it looks for groups of three, finds
//      none after the leading digit, and leaves the fraction group to swallow
//      the first separator, so `₹1,29,999` was captured as `1,29` and parsed as
//      1.29 -- roughly a thousandth of the price, in the direction that fires a
//      price-drop alert (issue #323).
//
//      Deliberately comma-only. Indian numbering is written with commas, and
//      admitting `.`, space or apostrophe here would change how malformed
//      western input such as `1.23.456` is read for no real-world gain.
//
//   2. The western system groups in threes, with the separator optional so an
//      unseparated `1299` still matches (issue #285).
const GROUPED_INTEGER = String.raw`(?:\d{1,2}(?:,\d{2})+,\d{3}|\d{1,3}(?:[,.\s']?\d{3})*)`;

// The fractional group is deliberately `\d+` rather than `\d{1,2}`. Capping it
// at two digits makes the group unmatchable when a third decimal follows, so the
// engine backtracks it to empty and `(?!\d)` is then satisfied by the separator
// -- which floors the value ("$1.4599" -> 1, "$1,299.9900" -> 1299). How many
// fraction digits are meaningful is a locale question, and `normalizePrice`
// already owns it; the pattern's job is only to capture the whole number.
const AMOUNT = String.raw`${GROUPED_INTEGER}(?:[.,]\d+)?`;

export const PRICE_PATTERNS = [
  // AUD $29.99 or USD 29.99 (Prefix currency codes)
  new RegExp(String.raw`(AUD|USD|GBP|EUR|CAD|JPY|INR|NZD|SGD|HKD|CHF)\s*([$€£¥₹])?\s*(${AMOUNT})(?!\d)`, 'i'),
  // $29.99 or $29,99 or $ 29.99 or $1'234.56
  new RegExp(String.raw`([$€£¥₹])\s*(${AMOUNT})(?!\d)`),
  // CHF 29.99 or Fr. 29.99 (Swiss franc prefix)
  new RegExp(String.raw`(CHF|Fr\.)\s*(${AMOUNT})(?!\d)`, 'i'),
  // 29.99 USD or 29,99 EUR or 29.99 CHF
  new RegExp(String.raw`(${AMOUNT})(?!\d)\s*(USD|EUR|GBP|CAD|AUD|JPY|INR|CHF)`, 'i'),
  // Plain number with optional decimal (fallback)
  new RegExp(String.raw`(\b${AMOUNT})(?!\d)`),
];

export const PAYMENT_DENY_LIST = [
  '/mo', 'per month', 'monthly payment', 'a month', 
  'payments starting', 'payment of', 'payments of'
];

/** Lower bound multiplier for plausible price drift relative to anchor price (50% of anchor) */
export const PRICE_DRIFT_LOWER = 0.5;

/** Upper bound multiplier for plausible price drift relative to anchor price (250% of anchor) */
export const PRICE_DRIFT_UPPER = 2.5;
