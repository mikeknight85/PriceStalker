import { describe, it, expect } from 'vitest';
import { RetailerConfig } from '../../../types/api';
import { computeConfigDiff, formatFailureReason } from './inspectorUtils';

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

  it('detects reordered selectors', () => {
    const baseline = {
      price_selectors: ['.a', '.b'],
    } as unknown as RetailerConfig;

    const diff = computeConfigDiff(baseline, {
      price_selectors: ['.b', '.a'],
    });

    expect(diff.hasChanges).toBe(true);
    expect(diff.items[0]?.reordered).toBe(true);
    expect(diff.items[0]?.added).toEqual([]);
    expect(diff.items[0]?.removed).toEqual([]);
  });

  it('formats scrape failure reasons clearly', () => {
    expect(formatFailureReason('bot_challenge', 'Cloudflare')).toContain('Cloudflare');
    expect(formatFailureReason('page_unavailable', 'HTTP 404')).toContain('HTTP 404');
    expect(formatFailureReason('auto_map_rejected')).toContain('AI auto-mapping');
    expect(formatFailureReason('browser_scraper_failed', 'Timeout')).toContain('Timeout');
    expect(formatFailureReason('no_price_found')).toContain('selector audit');
  });
});
