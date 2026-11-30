import { describe, it, expect } from 'vitest';
import { runConsensusPhase, ConsensusOptions } from '../../src/services/scraper/orchestration/consensus';
import type { PriceCandidate, ScrapedProductWithVoting } from '../../src/types/scraper';

/**
 * The out-of-stock guardrail judged the wrong candidate's evidence (issue #308,
 * finding 7).
 *
 * `winningGroupSources` is initialised from `findPriceConsensus`. The saved
 * preference branch already re-derives it when a preference wins, with a comment
 * saying why: "Leaving the consensus group's sources in place would have them
 * grade a different candidate's evidence." The arbitration branch did not, so
 * when consensus failed and AI or the anchor price chose a candidate, the
 * guardrail graded it on the sources of the group that *lost*.
 *
 * It read both ways. A lone arbitrated price inherited a multi-source group and
 * looked corroborated; a well-corroborated one inherited a single-source group
 * and did not. The first direction reopens the hole issue #167 closed -- an
 * uncorroborated json-ld price surviving the guardrail that exists to stop it --
 * and arbitration runs precisely when consensus failed, which is when the
 * corroboration test matters most.
 */

const makeOptions = (overrides: Partial<ConsensusOptions> = {}): ConsensusOptions => ({
  url: 'https://shop.example.com/p/1',
  html: '<html><body></body></html>',
  userId: 1,
  productId: 10,
  finalSkipAiExtraction: true,
  extractionSteps: [],
  ...overrides,
});

const makeResult = (overrides: Partial<ScrapedProductWithVoting> = {}): ScrapedProductWithVoting => ({
  name: 'Sample Product',
  price: null,
  imageUrl: null,
  url: 'https://shop.example.com/p/1',
  stockStatus: 'in_stock',
  aiStatus: null,
  priceCandidates: [],
  needsReview: false,
  ...overrides,
});

describe('issue #308: the OOS guardrail grades the arbitrated price, not the consensus group', () => {
  /*
   * Two groups of equal weight, so `findPriceConsensus` reports no consensus and
   * arbitration decides:
   *
   *   500 -> two 'site-specific' selectors, 1.0 each = 2.0 over two sources
   *   100 -> one bare 'json-ld', 2.0 over one source
   *
   * The anchor price picks 100. The 500 group is only there to be the group the
   * guardrail used to borrow its corroboration from.
   */
  const tiedCandidates: PriceCandidate[] = [
    { price: 500, currency: 'USD', method: 'site-specific', selector: '.hero' },
    { price: 500, currency: 'USD', method: 'site-specific', selector: '.hero-alt' },
    { price: 100, currency: 'USD', method: 'json-ld' },
  ];

  it('nullifies an arbitrated json-ld price that nothing corroborates', async () => {
    const result = makeResult({ priceCandidates: tiedCandidates, stockStatus: 'out_of_stock' });
    const steps: string[] = [];

    await runConsensusPhase(makeOptions({ anchorPrice: 100, extractionSteps: steps }), result);

    expect(result.selectedMethod).toBe('json-ld');
    // Before the fix this kept the price, reporting
    // "Retaining price 100 via high confidence method (json-ld)" -- because the
    // *other* group had two sources.
    expect(result.price).toBeNull();
    expect(result.needsReview).toBe(true);
    expect(result.reviewReason).toBe('oos_guardrail');
    expect(steps.join('\n')).toContain('uncorroborated json-ld');
  });

  it('does not touch the price when the arbitrated candidate is itself corroborated', async () => {
    // Same shape, but the arbitrated group carries two distinct sources of its
    // own. The guardrail must still retain it -- the fix narrows what counts as
    // corroboration, it does not make the guardrail trigger-happy.
    const candidates: PriceCandidate[] = [
      { price: 500, currency: 'USD', method: 'site-specific', selector: '.hero' },
      { price: 500, currency: 'USD', method: 'site-specific', selector: '.hero-alt' },
      { price: 500, currency: 'USD', method: 'site-specific', selector: '.hero-third' },
      { price: 100, currency: 'USD', method: 'json-ld' },
      { price: 100, currency: 'USD', method: 'site-specific', selector: '.buybox' },
    ];
    const result = makeResult({ priceCandidates: candidates, stockStatus: 'out_of_stock' });
    const steps: string[] = [];

    await runConsensusPhase(makeOptions({ anchorPrice: 100, extractionSteps: steps }), result);

    expect(result.price?.price).toBe(100);
    expect(result.reviewReason).not.toBe('oos_guardrail');
    expect(steps.join('\n')).toContain('Retaining price 100');
  });

  it('leaves the in-stock path alone', async () => {
    // The guardrail is out-of-stock only; an uncorroborated arbitrated price is
    // perfectly acceptable for a product that is in stock.
    const result = makeResult({ priceCandidates: tiedCandidates, stockStatus: 'in_stock' });

    await runConsensusPhase(makeOptions({ anchorPrice: 100 }), result);

    expect(result.price?.price).toBe(100);
    expect(result.reviewReason).not.toBe('oos_guardrail');
  });

  it('still grades a preference-selected price on its own sources', async () => {
    // The branch that was already correct, asserted so the two paths cannot
    // drift apart again.
    const candidates: PriceCandidate[] = [
      { price: 500, currency: 'USD', method: 'custom-css', selector: '.a' },
      { price: 500, currency: 'USD', method: 'custom-css', selector: '.b' },
      { price: 100, currency: 'USD', method: 'json-ld' },
    ];
    const result = makeResult({ priceCandidates: candidates, stockStatus: 'out_of_stock' });
    const steps: string[] = [];

    await runConsensusPhase(
      makeOptions({ preferredMethod: 'json-ld', anchorPrice: 100, extractionSteps: steps }),
      result
    );

    expect(result.selectedMethod).toBe('json-ld');
    expect(result.price).toBeNull();
    expect(steps.join('\n')).toContain('uncorroborated json-ld');
  });
});
