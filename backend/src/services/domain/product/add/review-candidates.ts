import type { PriceCandidate, ScrapedProductWithVoting } from '../../../../types/scraper';
import { extractPageOptions } from '../../../scraper/arbitrators/multi-option';
import { toOptionCandidates, variantPriceMethod } from '../../../scraper/arbitrators/variant-choice';
import { pricesMatch } from '../../../scraper/arbitrators/utils';

/**
 * The prices to offer in the price dialog.
 *
 * Every option of the page is listed with its own identity, which is what gets
 * stored when it is picked. A structured-data price that only repeats one of
 * them is dropped: picking it would track the same amount without saying which
 * option it belongs to.
 */
export function buildReviewCandidates(scraped: ScrapedProductWithVoting): PriceCandidate[] {
  const choice = scraped.variantChoice;
  const all = scraped.priceCandidates ?? [];
  let candidates = all;

  if (choice?.by === 'open' && choice.options.every(o => o.id?.startsWith('option:'))) {
    // Options known only by their label: the prices are already candidates.
    const byLabel = new Map(toOptionCandidates(extractPageOptions(all), '').map(c => [`${c.context}|${c.price}`, c.variant]));
    candidates = all.map(c => ({ ...c, variant: byLabel.get(`${c.context}|${c.price}`) }));
  } else {
    // A tracked variant that vanished is replaced by choosing again, so the
    // re-scan of such a product offers the options as well.
    const options = choice?.by === 'open' ? choice.options : choice?.by === 'user' ? scraped.discoveredVariants ?? [] : [];
    const method = variantPriceMethod(scraped.variantStrategy);
    const listed = toOptionCandidates(options, method);
    if (listed.length > 0) {
      candidates = [
        ...listed,
        ...all.filter(c => !c.variant && !(c.method === 'json-ld' && listed.some(o => pricesMatch(o.price, c.price)))),
      ];
    }
  }

  const review = candidates.map(({ price, currency, method, context, confidence, selector, variant }) => ({
    price, currency, method, context, confidence, selector, ...(variant ? { variant } : {}),
  }));

  if (scraped.memberPrice?.price) {
    review.push({
      price: scraped.memberPrice.price,
      currency: scraped.memberPrice.currency,
      method: 'member-price',
      context: 'Member / loyalty price',
      confidence: 0.90,
      selector: undefined,
    });
  }
  if (scraped.originalPrice?.price) {
    review.push({
      price: scraped.originalPrice.price,
      currency: scraped.originalPrice.currency,
      method: 'original-price',
      context: 'Original / RRP price',
      confidence: 0.85,
      selector: undefined,
    });
  }
  return review;
}
