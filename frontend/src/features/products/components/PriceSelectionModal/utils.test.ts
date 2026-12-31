import { describe, it, expect } from 'vitest';
import {
  REVIEW_REASON_COPY,
  getModalTitle,
  prepareModalCandidates,
  type ModalPriceCandidate,
  reviewedStock,
} from './utils';

describe('PriceSelectionModal multi-option helpers (#277)', () => {
  it('provides copy and modal title for multiple_options', () => {
    expect(REVIEW_REASON_COPY.multiple_options).toBe(
      'This page offers multiple product tiers or configurations. Select which one you want to track:'
    );
    expect(getModalTitle('multiple_options', 2)).toBe('Select Product Option');
    expect(getModalTitle('no_consensus', 2)).toBe('Multiple Prices Found');
    expect(getModalTitle('first_scan', 1)).toBe('Confirm Price');
  });

  it('orders candidates within the same tier and confidence by ascending price and preserves context on deduplication', () => {
    const prepared = prepareModalCandidates([
      {
        price: 1249,
        currency: 'AUD',
        method: 'json-ld',
        confidence: 0.95,
        context: 'Upgraded / top option',
      },
      {
        price: 1049,
        currency: 'AUD',
        method: 'json-ld',
        confidence: 0.95,
      },
      {
        price: 1049,
        currency: 'AUD',
        method: 'json-ld',
        confidence: 0.95,
        context: 'Base / starting option',
      },
    ]);

    expect(prepared).toHaveLength(2);
    expect(prepared[0].price).toBe(1049);
    expect(prepared[0].context).toBe('Base / starting option');
    expect(prepared[1].price).toBe(1249);
    expect(prepared[1].context).toBe('Upgraded / top option');
  });

  it('places higher-confidence json-ld options above broad regex custom-css matches when reviewReason is multiple_options', () => {
    const input = [
      {
        price: 249,
        currency: 'AUD',
        method: 'custom-css',
        selector: 'regex:/[\\d,]+\\.\\d{2}/',
        confidence: 0.9,
      },
      {
        price: 1049,
        currency: 'AUD',
        method: 'json-ld',
        confidence: 0.95,
        context: 'Base / starting option',
      },
      {
        price: 1249,
        currency: 'AUD',
        method: 'json-ld',
        confidence: 0.95,
        context: 'Upgraded / top option',
      },
    ];

    const multiOption = prepareModalCandidates(input, 'multiple_options');
    expect(multiOption.map(c => c.price)).toEqual([1049, 1249, 249]);

    const defaultOrder = prepareModalCandidates(input, 'no_consensus');
    expect(defaultOrder.map(c => c.price)).toEqual([249, 1049, 1249]);
  });
});

describe('options that carry an identity (#277)', () => {
  const option = (id: string, price: number) => ({
    price, currency: 'USD', method: 'json-ld', confidence: 0.95, context: id,
    variant: { variant_id: id, variant_options: null, variant_label: id },
  });

  it('keeps two options at the same price apart', () => {
    expect(prepareModalCandidates([option('red', 50), option('blue', 50)], 'multiple_options').map(c => c.variant?.variant_id))
      .toEqual(['red', 'blue']);
  });

  it('lists the options before other prices of the page', () => {
    const pagePrice: ModalPriceCandidate = { price: 10, currency: 'USD', method: 'custom-css', confidence: 0.99 };
    expect(prepareModalCandidates([pagePrice, option('red', 50)], 'multiple_options')[0].variant?.variant_id).toBe('red');
  });
});

describe('reviewedStock', () => {
  const review = { stockStatus: 'out_of_stock', stockFromBrowser: true };
  const option = { variant_id: 'a', variant_options: null, variant_label: 'A' };

  it('keeps where the status of the page came from', () => {
    expect(reviewedStock(review)).toEqual(review);
    expect(reviewedStock({ stockStatus: 'in_stock' })).toEqual({ stockStatus: 'in_stock', stockFromBrowser: undefined });
  });

  it('gives a picked option its own status, never the one the browser read for the whole page', () => {
    expect(reviewedStock(review, { ...option, stock_status: 'in_stock' })).toEqual({ stockStatus: 'in_stock', stockFromBrowser: false });
    expect(reviewedStock(review, option)).toEqual({ stockStatus: 'unknown', stockFromBrowser: false });
    expect(reviewedStock({ stockStatus: 'in_stock' }, option).stockStatus).toBe('in_stock');
  });
});
