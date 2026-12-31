import { describe, it, expect } from 'vitest';
import { RetailerConfig } from '../../../types/api';
import { computeConfigDiff, describeMissingPrice, rebaseDraft, toSelectorChanges } from './inspectorUtils';

describe('inspectorUtils', () => {
  it('computes added, removed, and reordered selector diffs without touching unmodified fields', () => {
    const baseline = {
      id: 1,
      domain: 'example.com',
      price_selectors: ['.old-price', '.fallback-price'],
      name_selectors: ['h1'],
      exclusion_selectors: [],
    } as unknown as RetailerConfig;

    expect(computeConfigDiff(baseline, {})).toEqual({
      hasChanges: false,
      items: [],
    });

    const diff = computeConfigDiff(baseline, {
      price_selectors: ['.new-price', '.fallback-price'],
      exclusion_selectors: ['.carousel'],
    });

    expect(diff.hasChanges).toBe(true);
    expect(diff.items).toHaveLength(2);
    expect(diff.items[0]).toEqual({
      category: 'price',
      field: 'price_selectors',
      label: 'Standard Price',
      added: ['.new-price'],
      removed: ['.old-price'],
      reordered: false,
    });
    expect(diff.items[1]).toEqual({
      category: 'exclusion',
      field: 'exclusion_selectors',
      label: 'Exclusion',
      added: ['.carousel'],
      removed: [],
      reordered: false,
    });
  });

  it('saves only the lists that differ from what is stored', () => {
    const baseline = { price_selectors: ['.a', '.b'], name_selectors: null } as unknown as RetailerConfig;

    expect(toSelectorChanges(baseline, { price_selectors: ['.a', '.b'], name_selectors: ['h1'] })).toEqual({
      name_selectors: { from: [], to: ['h1'] },
    });
    expect(toSelectorChanges(null, { stock_selectors: [] })).toEqual({});
  });

  it('moves a draft onto a config that changed, keeping learned selectors and dropping removed ones', () => {
    const old = { price_selectors: ['.a', '.b'] } as unknown as RetailerConfig;
    const fresh = { price_selectors: ['.learned', '.a'] } as unknown as RetailerConfig;

    expect(rebaseDraft(old, { price_selectors: ['.mine', '.a', '.b'] }, fresh)).toEqual({
      price_selectors: ['.mine', '.a', '.learned'],
    });
    // Removing .a stays, although the other change kept it.
    expect(rebaseDraft(old, { price_selectors: ['.b'] }, { price_selectors: ['.a', '.b', '.c'] } as unknown as RetailerConfig)).toEqual({
      price_selectors: ['.b', '.c'],
    });
    // The same edit was saved elsewhere, so nothing is left to save.
    expect(rebaseDraft(old, { price_selectors: ['.b'] }, { price_selectors: ['.b'] } as unknown as RetailerConfig)).toEqual({});
  });

  it('explains every reason the backend can give for a missing price', () => {
    const reason = (failureReason?: string, rest: object = {}) =>
      describeMissingPrice({ failureReason, stockStatus: 'unknown', ...rest });

    expect(reason('bot_challenge', { failureDetail: 'Cloudflare' })).toContain('(Cloudflare)');
    expect(reason('page_unavailable', { unavailableReason: 'http_404' })).toContain('404');
    expect(reason('page_unavailable', { failureDetail: 'HTTP 503' })).toContain('HTTP 503');
    expect(reason('browser_scraper_disabled')).toContain('switched off');
    expect(reason('site_maintenance')).toContain('maintenance');
    expect(reason('variant_not_found')).toContain('no longer listed');
    expect(reason('variant_choice_needed')).toContain('several options');
    expect(reason('no_variants_found')).toContain('options');
    expect(reason('no_price_found')).toContain('no selector');
    expect(reason(undefined, { stockStatus: 'out_of_stock' })).toContain('normal');
  });
});
