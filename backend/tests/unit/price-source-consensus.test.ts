import { describe, it, expect } from 'vitest';
import { findPriceConsensus } from '../../src/services/scraper/arbitrators/consensus';
import { runConsensusPhase, ConsensusOptions } from '../../src/services/scraper/orchestration/consensus';
import type { PriceCandidate, ScrapedProductWithVoting } from '../../src/types/scraper';

/**
 * A price-source candidate (issue #352) is weighed like any other: it can
 * carry a scrape alone when the page has nothing, it is outvoted by a
 * retailer's own rule, and it does not get past the out-of-stock guardrails.
 */

const sourced = (price: number): PriceCandidate => ({
  price,
  currency: 'USD',
  method: 'price-source',
  confidence: 0.9,
});

describe('price-source weight in findPriceConsensus', () => {
  it('reaches consensus alone when the page produced no price', () => {
    const result = findPriceConsensus([sourced(25.99)]);
    expect(result.hasConsensus).toBe(true);
    expect(result.price?.price).toBe(25.99);
    expect(result.price?.method).toBe('price-source');
  });

  it('beats generic selectors', () => {
    const result = findPriceConsensus([
      sourced(25.99),
      { price: 19.99, currency: 'USD', method: 'generic-css', selector: '.price' },
      { price: 19.99, currency: 'USD', method: 'generic-css', selector: '.amount' },
    ]);
    expect(result.price?.price).toBe(25.99);
  });

  it('is outvoted by the retailer\'s own rule', () => {
    const result = findPriceConsensus([
      sourced(25.99),
      { price: 31, currency: 'USD', method: 'custom-css', selector: '#corePrice_feature_div .a-offscreen' },
    ]);
    expect(result.price?.price).toBe(31);
    expect(result.hasConsensus).toBe(true);
  });

  it('ties with an uncorroborated json-ld price, which sends the scrape to arbitration', () => {
    const result = findPriceConsensus([
      sourced(25.99),
      { price: 31, currency: 'USD', method: 'json-ld' },
    ]);
    expect(result.hasConsensus).toBe(false);
  });

  it('corroborates a page price it agrees with', () => {
    const result = findPriceConsensus([
      sourced(25.99),
      { price: 25.99, currency: 'USD', method: 'custom-css', selector: '.a-offscreen' },
    ]);
    expect(result.price?.price).toBe(25.99);
    expect(result.winningGroupSources.size).toBe(2);
  });

  it('cannot override a deal price, which keeps its strict priority', () => {
    const result = findPriceConsensus([
      sourced(25.99),
      { price: 21, currency: 'USD', method: 'deal-price', selector: '.deal' },
    ]);
    expect(result.price?.method).toBe('deal-price');
  });
});

describe('price-source candidates and the out-of-stock guardrails', () => {
  const options = (steps: string[]): ConsensusOptions => ({
    url: 'https://www.amazon.com/dp/B0B92YY65J',
    html: '',
    userId: 1,
    productId: 10,
    finalSkipAiExtraction: true,
    extractionSteps: steps,
  });

  const result = (overrides: Partial<ScrapedProductWithVoting>): ScrapedProductWithVoting => ({
    name: 'Earbuds',
    price: null,
    imageUrl: null,
    url: 'https://www.amazon.com/dp/B0B92YY65J',
    stockStatus: 'in_stock',
    aiStatus: null,
    priceCandidates: [],
    needsReview: false,
    ...overrides,
  });

  it('wins an in-stock scrape on its own', async () => {
    const res = result({ priceCandidates: [sourced(25.99)] });
    await runConsensusPhase(options([]), res);
    expect(res.price).toEqual({ price: 25.99, currency: 'USD' });
    expect(res.selectedMethod).toBe('price-source');
  });

  it('is nullified and sent for review when the page says out of stock', async () => {
    const steps: string[] = [];
    const res = result({ stockStatus: 'out_of_stock', priceCandidates: [sourced(25.99)] });
    await runConsensusPhase(options(steps), res);
    expect(res.price).toBeNull();
    expect(res.needsReview).toBe(true);
    expect(res.reviewReason).toBe('oos_guardrail');
    expect(steps.join('\n')).toContain('low confidence method (price-source)');
  });

  it('does not count as a second source for an out-of-stock page', async () => {
    const steps: string[] = [];
    const res = result({
      stockStatus: 'out_of_stock',
      priceCandidates: [{ price: 25.99, currency: 'USD', method: 'json-ld', confidence: 0.95 }, sourced(25.99)],
    });
    await runConsensusPhase(options(steps), res);
    expect(res.price).toBeNull();
    expect(steps.join('\n')).toContain('uncorroborated json-ld');
  });

  it('is honoured when the user picked it in the Voting Modal', async () => {
    const res = result({
      priceCandidates: [
        sourced(25.99),
        { price: 31, currency: 'USD', method: 'custom-css', selector: '.a-offscreen' },
      ],
    });
    await runConsensusPhase({ ...options([]), preferredMethod: 'price-source' }, res);
    expect(res.price?.price).toBe(25.99);
  });
});
