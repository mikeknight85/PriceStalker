import { CheerioAPI } from 'cheerio';
import { PriceCandidate } from '../../../types/scraper';
import { settingsCache } from '../../../utils/cache';
import { CANONICAL_SELECTOR_ARRAYS } from '../../../utils/system/cache/SettingsCache';
import { evaluatePriceSelectors } from './price-utils';

const BUILT_IN_SELECTORS = new Set(CANONICAL_SELECTOR_ARRAYS.generic_price_selectors);

/**
 * Whether a default price selector leaves out former prices and bare discounts.
 *
 * The built-in ones are broad: `.price` also matches `class="price former"`,
 * and `[class*="price"]` a "-60%" in `price-sale-info`.
 * A selector that an administrator added to the list is taken as written.
 */
export function skipsFormerPrices(selector: string): boolean {
  return BUILT_IN_SELECTORS.has(selector.trim());
}

/**
 * Extracts price candidates using generic price selectors from system settings.
 */
export async function extractGenericPriceCandidates($: CheerioAPI, currencyHint?: string, localeHint?: string, selectors?: string[], html?: string): Promise<PriceCandidate[]> {
  const finalSelectors = selectors || await settingsCache.getPriceSelectors();
  const evaluate = (skipsFormer?: (selector: string) => boolean) => evaluatePriceSelectors(
    $,
    finalSelectors,
    'generic-css',
    0.6,
    currencyHint,
    localeHint,
    40,
    true,
    html,
    skipsFormer
  );

  const current = evaluate(skipsFormerPrices);
  // With every price left out, the marks do not mean what they say.
  return current.length > 0 ? current : evaluate();
}
