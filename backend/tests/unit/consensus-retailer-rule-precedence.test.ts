import { describe, it, expect } from 'vitest';
import { findPriceConsensus } from '../../src/services/scraper/arbitrators/consensus';
import type { PriceCandidate } from '../../src/types/scraper';

/**
 * A retailer's own price rule outranks the page's JSON-LD (issue #308,
 * finding 1).
 *
 * The weighted fallback in `arbitrators/consensus.ts` is introduced by:
 *
 *   // 3. Weighted Fallback (Custom CSS > JSON-LD > Generic)
 *
 * and then assigned weights that say the opposite: `json-ld` 2.0 against
 * `custom-css` 1.5. The Extraction Rules page states the same order as the
 * comment -- "Retailer rules -> These default rules -> Built-in fallbacks" --
 * and `price-selector-precedence.test.ts` already pins that order for which
 * selectors *run*. Only the scoring of what they found disagreed.
 *
 * There is no second source to make up the difference, either. When a retailer
 * has `price_selectors`, `extractAllPriceCandidates` runs those *or* the global
 * generic list, never both ("skips the generic standard pass when the retailer
 * has its own standard rules", same file). So a retailer `custom-css` candidate
 * cannot pick up the +0.2 a `generic-css` agreement would add, and a single
 * uncorroborated `json-ld` candidate beat a retailer's configured rule every
 * time -- including on the sites where someone configured that rule precisely
 * because the JSON-LD carries an ex-VAT figure, an RRP, or the wrong variant.
 *
 * Both weights arrived in the initial v2 import (84be6cc) and were never tuned
 * afterwards, so the disagreement is an oversight rather than a decision.
 */

const candidate = (over: Partial<PriceCandidate>): PriceCandidate => ({
  price: 100,
  currency: 'USD',
  method: 'custom-css',
  ...over,
});

describe('issue #308 finding 1: retailer rules outrank json-ld', () => {
  it('prefers a retailer custom-css rule over an uncorroborated json-ld price', () => {
    const result = findPriceConsensus([
      candidate({ price: 100, method: 'custom-css', selector: '.buybox .price' }),
      candidate({ price: 129.99, method: 'json-ld' }),
    ]);

    // Before the fix this returned 129.99 via json-ld: 2.0 against 1.5, with no
    // generic pass available to corroborate the retailer's rule.
    expect(result.price?.price).toBe(100);
    expect(result.price?.method).toBe('custom-css');
    expect(result.hasConsensus).toBe(true);
  });

  it('still prefers json-ld over a generic selector', () => {
    const result = findPriceConsensus([
      candidate({ price: 100, method: 'generic-css', selector: '.price' }),
      candidate({ price: 129.99, method: 'json-ld' }),
    ]);

    // The middle of the documented order. Raising custom-css must not disturb it.
    expect(result.price?.price).toBe(129.99);
    expect(result.price?.method).toBe('json-ld');
  });

  it('keeps a lone json-ld candidate above the consensus threshold', () => {
    const result = findPriceConsensus([candidate({ price: 129.99, method: 'json-ld' })]);

    // The fix raises custom-css rather than lowering json-ld, precisely so this
    // stays true. Dropping json-ld below 1.0 would push every json-ld-only
    // retailer into AI arbitration or manual review.
    expect(result.price?.price).toBe(129.99);
    expect(result.hasConsensus).toBe(true);
  });

  it('lets json-ld win when it agrees with the retailer rule', () => {
    const result = findPriceConsensus([
      candidate({ price: 100, method: 'custom-css', selector: '.buybox .price' }),
      candidate({ price: 100, method: 'json-ld' }),
    ]);

    // Agreement is the common case and must stay corroborated: two distinct
    // sources in the winning group, which is what the out-of-stock guardrail
    // reads to decide whether a price is corroborated (issue #167).
    expect(result.price?.price).toBe(100);
    expect(result.winningGroupSources.size).toBe(2);
    expect(result.hasConsensus).toBe(true);
  });

  it('keeps an expert rule above a retailer rule', () => {
    const result = findPriceConsensus([
      candidate({ price: 100, method: 'custom-css', selector: '.buybox .price' }),
      candidate({ price: 129.99, method: 'expert-ai', selector: '.expert' }),
    ]);

    // The top of the order. custom-css moves up past json-ld, not past expert-*.
    expect(result.price?.price).toBe(129.99);
    expect(result.price?.method).toBe('expert-ai');
  });

  it('does not let a single generic selector reach consensus on its own', () => {
    const result = findPriceConsensus([candidate({ price: 100, method: 'generic-css', selector: '.price' })]);

    // The floor the weights have to preserve: one unconfigured generic match is
    // not evidence of anything (finding 4 proposes raising this, but not to the
    // point where one selector alone suffices).
    expect(result.hasConsensus).toBe(false);
  });
});
