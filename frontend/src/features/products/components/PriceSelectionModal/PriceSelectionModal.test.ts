import { describe, expect, it } from 'vitest';
import { getCandidateContextText } from './PriceSelectionModal';

describe('getCandidateContextText', () => {
  it('falls back to method description when context only repeats the price', () => {
    expect(
      getCandidateContextText({
        price: 249,
        currency: 'AUD',
        method: 'generic-css',
        context: '$249.00',
        confidence: 0.5,
      })
    ).toBe('Found using general price selectors');

    expect(
      getCandidateContextText({
        price: 249,
        currency: 'AUD',
        method: 'custom-css',
        context: 'AUD 249.00',
        confidence: 0.9,
      })
    ).toBe('Matched configured retailer selector');
  });

  it('preserves descriptive labels alongside the price', () => {
    expect(
      getCandidateContextText({
        price: 449,
        currency: 'AUD',
        method: 'generic-css',
        context: 'Frame Only $449.00',
        confidence: 0.5,
      })
    ).toBe('Frame Only $449.00');

    expect(
      getCandidateContextText({
        price: 399,
        currency: 'AUD',
        method: 'original-price',
        context: 'RRP $399.00',
        confidence: 0.95,
      })
    ).toBe('RRP $399.00');
  });
});
