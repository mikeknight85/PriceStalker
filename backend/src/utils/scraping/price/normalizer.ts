import { CURRENCY_FALLBACK_LOCALE } from './constants';

/**
 * Turns a retailer's price text into a number.
 *
 * The whole job is deciding what `.` and `,` mean in the string, because the
 * two readings of `1.299` differ by a factor of a thousand. The order of
 * authority is: what the string itself can possibly be, then the locale, then
 * the configured currency (issue #293), then a documented default.
 */

/**
 * The decimal separator a locale uses, or null when the locale is unusable.
 *
 * `Intl` accepts syntactically valid but unsupported locale tags by silently
 * resolving them to the host default. That would make price parsing depend on
 * the operating system's ICU data, so an unsupported tag counts as no locale.
 *
 * Only the decimal separator is read. The grouping separator is deliberately
 * not consulted: the old code compared it against the input and skipped its
 * format checks whenever the two did not match, which is why every
 * comma-decimal price silently lost its fraction under `de-CH` (whose grouping
 * separator is an apostrophe, so neither `groupSep === ','` branch could ever
 * fire and the comma reached `parseFloat` unconverted -- `1'299,50` became
 * 1299, `0,50` became 0).
 */
function localeDecimalSeparator(locale: string | undefined): ',' | '.' | null {
  if (!locale) return null;
  // The database stores locales with underscores (en_AU, zh_Hans_MO); Intl
  // requires hyphens throughout, not just in the first position.
  const clean = locale.replace(/_/g, '-');
  try {
    if (Intl.NumberFormat.supportedLocalesOf([clean]).length === 0) return null;
    const sep = new Intl.NumberFormat(clean)
      .formatToParts(1234.5)
      .find(p => p.type === 'decimal')?.value;
    return sep === ',' ? ',' : sep === '.' ? '.' : null;
  } catch {
    // RangeError on an ill-formed tag ("invalid-locale").
    return null;
  }
}

/**
 * Decides whether the one `sep` in `core` is a decimal point or a thousands
 * separator. `core` holds digits, `.` and `,` only.
 */
function isDecimalSeparator(
  core: string,
  sep: ',' | '.',
  localeDecimal: ',' | '.' | null
): boolean {
  // Grouping runs in threes: the leading group is one to three digits and every
  // later one is exactly three. A string that does not have that shape cannot
  // be grouped, whatever the locale claims -- which is what makes `1299,5` a
  // price of 1299.50 and not 12995 (issue #294). The old rule asked only
  // whether the fraction was exactly two digits long, so one digit multiplied
  // the price by ten and three digits by a thousand.
  const groupingShape = sep === ',' ? /^\d{1,3}(?:,\d{3})+$/ : /^\d{1,3}(?:\.\d{3})+$/;
  if (!groupingShape.test(core)) return true;

  // The shape fits both readings -- `1.299` is 1299 in Berlin and 1.30 in
  // Boston -- so only a locale can settle it.
  if (localeDecimal) return sep === localeDecimal;

  // Nothing to go on. Hold the historical default: a lone period is a decimal
  // point, a lone comma groups. Do not "improve" this without a signal; the
  // two answers are 1000x apart and both directions fire a false alert.
  return sep === '.';
}

/**
 * Normalizes a price string using locale-aware separation logic.
 *
 * `currencyHint` is used only when `localeHint` is absent or unusable, so an
 * explicit locale always wins (issue #293).
 */
export function normalizePrice(
  priceStr: string,
  localeHint?: string,
  currencyHint?: string
): number | null {
  if (!priceStr) return null;

  // Reduce the input to digits and the two characters that can carry a role.
  // Everything else is decoration (currency symbols, letters) or a thousands
  // separator that cannot be anything else: spaces of every width, the ASCII
  // apostrophe, the typographic one. Discarding them in one move is what lets
  // the rest of this function ignore the locale's grouping separator entirely.
  const core = priceStr.replace(/[^\d.,]/g, '');
  if (!/\d/.test(core)) return null;

  const localeDecimal =
    localeDecimalSeparator(localeHint) ??
    localeDecimalSeparator(
      currencyHint ? CURRENCY_FALLBACK_LOCALE[currencyHint.trim().toUpperCase()] : undefined
    );

  const commas = (core.match(/,/g) || []).length;
  const periods = (core.match(/\./g) || []).length;

  let decimal: ',' | '.' | null = null;
  if (commas > 0 && periods > 0) {
    // Both appear, so the rightmost is the decimal point and the other groups.
    // No locale overrides this: a number has at most one decimal point.
    decimal = core.lastIndexOf(',') > core.lastIndexOf('.') ? ',' : '.';
  } else if (commas > 1 || periods > 1) {
    // One kind, repeated -- it has to be grouping. `parseFloat` used to be
    // handed these untouched and stopped at the second separator, reading
    // `1.234.567` as 1.23.
    decimal = null;
  } else if (commas === 1) {
    decimal = isDecimalSeparator(core, ',', localeDecimal) ? ',' : null;
  } else if (periods === 1) {
    decimal = isDecimalSeparator(core, '.', localeDecimal) ? '.' : null;
  }

  let normalized: string;
  if (decimal === ',') {
    normalized = core.replace(/\./g, '').replace(/,/g, '.');
  } else if (decimal === '.') {
    normalized = core.replace(/,/g, '');
  } else {
    normalized = core.replace(/[.,]/g, '');
  }

  const price = parseFloat(normalized);
  return Number.isNaN(price) ? null : Math.round(price * 100) / 100;
}
